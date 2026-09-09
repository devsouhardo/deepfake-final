from __future__ import annotations

import logging
from datetime import UTC, date, datetime
from typing import Any

from .account_gates import assert_account_gates
from .auth import AuthUser
from .check_first_store import SELECT_COLUMNS, _default_row
from .config import Settings
from .db import get_pool
from .db_rows import account_row_to_dict, check_first_row_to_dict

logger = logging.getLogger(__name__)

ACCOUNT_COLUMNS = """
    user_id, full_name, email, phone_number, phone_verified_at, signup_method,
    onboarding_status, stripe_customer_id, stripe_subscription_id, payment_status,
    access_status, card_added_at, trial_started_at, trial_ends_at,
    total_videos_checked, total_deepfake_found, total_real_found,
    total_partial_clean, total_not_sure, usage_date, videos_checked_today,
    deepfake_found_today, real_found_today, partial_clean_today, not_sure_today,
    last_checked_at, last_payment_checked_at, created_at, updated_at
"""


def _maybe_reset_daily(account: dict[str, Any], today: date) -> dict[str, Any]:
    usage = account.get("usage_date")
    if isinstance(usage, str):
        usage_date = date.fromisoformat(usage)
    elif isinstance(usage, date):
        usage_date = usage
    else:
        usage_date = today
    if usage_date >= today:
        return account
    account = dict(account)
    account["usage_date"] = today
    account["videos_checked_today"] = 0
    account["deepfake_found_today"] = 0
    account["real_found_today"] = 0
    account["partial_clean_today"] = 0
    account["not_sure_today"] = 0
    return account


async def execute_check_start(
    *,
    auth_user: AuthUser,
    settings: Settings,
    video_uuid: str,
    url: str | None,
    platform_name: str | None,
    channel_id: str | None,
    video_length_seconds: float | None,
    checked_from_second: float | None,
    scan_id: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any], int]:
    """Single-transaction check/start: account gates, usage, check_first, session."""
    pool = get_pool()
    if pool is None:
        raise RuntimeError("database pool is not initialized")

    now = datetime.now(tz=UTC)
    today = now.date()

    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute(
                """
                INSERT INTO public.user_accounts (user_id, onboarding_status)
                VALUES ($1, 'phone_required')
                ON CONFLICT (user_id) DO NOTHING
                """,
                auth_user.user_id,
            )

            account_row = await conn.fetchrow(
                f"SELECT {ACCOUNT_COLUMNS} FROM public.user_accounts WHERE user_id = $1",
                auth_user.user_id,
            )
            if account_row is None:
                raise RuntimeError(f"account not found for {auth_user.user_id}")
            account = account_row_to_dict(account_row)
            account = _maybe_reset_daily(account, today)

            # Kept deliberately after the phone gate was removed (#121): this
            # transaction is where an account first gets INSERTed, and this UPDATE is
            # the only thing that backfills its identity columns -- email, full_name,
            # phone_number -- from the JWT on that path. The onboarding advance below
            # now happens unconditionally, so what survives here is the data write.
            if not account.get("phone_verified_at"):
                phone_confirmed = bool(
                    auth_user.phone
                    or auth_user.user_metadata.get("phone_verified")
                    or auth_user.user_metadata.get("phone_confirmed_at")
                )
                if phone_confirmed or auth_user.phone:
                    phone_number = auth_user.phone or account.get("phone_number")
                    await conn.execute(
                        """
                        UPDATE public.user_accounts SET
                            phone_number = COALESCE($2, phone_number),
                            phone_verified_at = COALESCE(phone_verified_at, $3),
                            onboarding_status = CASE
                                WHEN onboarding_status = 'phone_required' THEN 'card_required'
                                ELSE onboarding_status
                            END,
                            email = COALESCE($4, email),
                            full_name = COALESCE($5, full_name),
                            updated_at = NOW()
                        WHERE user_id = $1
                        """,
                        auth_user.user_id,
                        phone_number,
                        now,
                        auth_user.email,
                        auth_user.user_metadata.get("full_name")
                        or auth_user.user_metadata.get("name"),
                    )
                    account_row = await conn.fetchrow(
                        f"SELECT {ACCOUNT_COLUMNS} FROM public.user_accounts WHERE user_id = $1",
                        auth_user.user_id,
                    )
                    account = account_row_to_dict(account_row)  # type: ignore[arg-type]
                    account = _maybe_reset_daily(account, today)

            if account.get("onboarding_status") == "phone_required":
                await conn.execute(
                    """
                    UPDATE public.user_accounts SET
                        onboarding_status = 'card_required',
                        updated_at = NOW()
                    WHERE user_id = $1 AND onboarding_status = 'phone_required'
                    """,
                    auth_user.user_id,
                )
                account_row = await conn.fetchrow(
                    f"SELECT {ACCOUNT_COLUMNS} FROM public.user_accounts WHERE user_id = $1",
                    auth_user.user_id,
                )
                account = account_row_to_dict(account_row)  # type: ignore[arg-type]
                account = _maybe_reset_daily(account, today)

            assert_account_gates(account, settings)

            usage = account.get("usage_date")
            if isinstance(usage, str):
                usage_date = date.fromisoformat(usage)
            elif isinstance(usage, date):
                usage_date = usage
            else:
                usage_date = today

            if usage_date < today:
                account_row = await conn.fetchrow(
                    f"""
                    UPDATE public.user_accounts SET
                        usage_date = $2,
                        videos_checked_today = 0,
                        deepfake_found_today = 0,
                        real_found_today = 0,
                        partial_clean_today = 0,
                        not_sure_today = 0,
                        updated_at = NOW()
                    WHERE user_id = $1
                    RETURNING {ACCOUNT_COLUMNS}
                    """,
                    auth_user.user_id,
                    today,
                )
                account = account_row_to_dict(account_row)  # type: ignore[arg-type]
                assert_account_gates(account, settings)

            account_row = await conn.fetchrow(
                f"""
                UPDATE public.user_accounts SET
                    videos_checked_today = videos_checked_today + 1,
                    total_videos_checked = total_videos_checked + 1,
                    last_checked_at = NOW(),
                    updated_at = NOW()
                WHERE user_id = $1
                RETURNING {ACCOUNT_COLUMNS}
                """,
                auth_user.user_id,
            )
            account = account_row_to_dict(account_row)  # type: ignore[arg-type]

            cf_row = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            if cf_row:
                await conn.execute(
                    """
                    UPDATE public.check_first
                    SET search_count = search_count + 1,
                        last_searched_at = $2,
                        url = COALESCE($3, url),
                        platform_name = COALESCE($4, platform_name),
                        channel_id = COALESCE($5, channel_id),
                        video_length_seconds = COALESCE($6, video_length_seconds)
                    WHERE video_uuid = $1
                    """,
                    video_uuid,
                    now,
                    url,
                    platform_name,
                    channel_id,
                    video_length_seconds,
                )
            else:
                await conn.execute(
                    """
                    INSERT INTO public.check_first (
                        video_uuid, url, channel_id, platform_name, video_length_seconds,
                        analysis_status, search_count, first_checked_at, last_checked_at,
                        last_searched_at
                    ) VALUES ($1, $2, $3, $4, $5, 'pending', 1, $6, $6, $6)
                    ON CONFLICT (video_uuid) DO NOTHING
                    """,
                    video_uuid,
                    url,
                    channel_id,
                    platform_name,
                    video_length_seconds,
                    now,
                )
            cf_row = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            check_first = (
                check_first_row_to_dict(cf_row)
                if cf_row
                else _default_row(
                    video_uuid=video_uuid,
                    url=url,
                    platform_name=platform_name,
                    channel_id=channel_id,
                    video_length_seconds=video_length_seconds,
                )
            )

            session_row = await conn.fetchrow(
                """
                INSERT INTO public.user_video_checks (
                    user_id, video_uuid, checked_from_second, result_shown, session_status, scan_id
                ) VALUES ($1, $2, $3, NULL, 'started', $4)
                RETURNING id
                """,
                auth_user.user_id,
                video_uuid,
                checked_from_second,
                scan_id,
            )
            session_id = int(session_row["id"]) if session_row else 0

    return account, check_first, session_id
