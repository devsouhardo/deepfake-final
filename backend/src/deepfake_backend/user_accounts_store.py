from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any

import asyncpg

from .auth import AuthUser
from .config import Settings, get_settings
from .db import get_pool

ACCOUNT_COLUMNS = """
    user_id, full_name, email, phone_number, phone_verified_at, signup_method,
    onboarding_status, stripe_customer_id, stripe_subscription_id, payment_status,
    access_status, card_added_at, trial_started_at, trial_ends_at,
    total_videos_checked, total_deepfake_found, total_real_found,
    total_partial_clean, total_not_sure, usage_date, videos_checked_today,
    deepfake_found_today, real_found_today, partial_clean_today, not_sure_today,
    last_checked_at, last_payment_checked_at, created_at, updated_at
"""


def _row_to_dict(record: asyncpg.Record) -> dict[str, Any]:
    d = dict(record)
    for key in (
        "phone_verified_at",
        "card_added_at",
        "trial_started_at",
        "trial_ends_at",
        "last_checked_at",
        "last_payment_checked_at",
        "created_at",
        "updated_at",
    ):
        val = d.get(key)
        if val is not None and hasattr(val, "isoformat"):
            d[key] = val.isoformat()
    usage = d.get("usage_date")
    if isinstance(usage, date):
        d["usage_date"] = usage.isoformat()
    return d


class UserAccountsStore:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool

    @classmethod
    def from_settings(cls, settings: Settings | None = None) -> UserAccountsStore | None:
        settings = settings or get_settings()
        if not settings.user_db_enabled:
            return None
        pool = get_pool()
        if pool is None:
            return None
        return cls(pool)

    async def get_account(self, user_id: str) -> dict[str, Any] | None:
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                f"SELECT {ACCOUNT_COLUMNS} FROM public.user_accounts WHERE user_id = $1",
                user_id,
            )
            if not row:
                return None
            account = _row_to_dict(row)
            return await self._maybe_reset_daily(conn, account)

    async def ensure_account(self, user_id: str) -> dict[str, Any]:
        account = await self.get_account(user_id)
        if account:
            return account
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO public.user_accounts (user_id, onboarding_status)
                VALUES ($1, 'phone_required')
                ON CONFLICT (user_id) DO NOTHING
                """,
                user_id,
            )
        account = await self.get_account(user_id)
        if not account:
            raise RuntimeError(f"Failed to ensure user_accounts row for {user_id}")
        return account

    async def advance_past_phone_if_disabled(
        self,
        user_id: str,
        settings: Settings,
    ) -> dict[str, Any]:
        account = await self.ensure_account(user_id)
        if settings.phone_verification_required:
            return account
        if account.get("onboarding_status") != "phone_required":
            return account
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_accounts SET
                    onboarding_status = 'card_required',
                    updated_at = NOW()
                WHERE user_id = $1 AND onboarding_status = 'phone_required'
                """,
                user_id,
            )
        refreshed = await self.get_account(user_id)
        return refreshed or account

    async def _maybe_reset_daily(
        self,
        conn: asyncpg.Connection,
        account: dict[str, Any],
    ) -> dict[str, Any]:
        today = date.today()
        usage = account.get("usage_date")
        if isinstance(usage, str):
            usage_date = date.fromisoformat(usage)
        elif isinstance(usage, date):
            usage_date = usage
        else:
            usage_date = today
        if usage_date >= today:
            return account
        await conn.execute(
            """
            UPDATE public.user_accounts SET
                usage_date = $2,
                videos_checked_today = 0,
                deepfake_found_today = 0,
                real_found_today = 0,
                partial_clean_today = 0,
                not_sure_today = 0,
                updated_at = NOW()
            WHERE user_id = $1
            """,
            account["user_id"],
            today,
        )
        row = await conn.fetchrow(
            f"SELECT {ACCOUNT_COLUMNS} FROM public.user_accounts WHERE user_id = $1",
            account["user_id"],
        )
        return _row_to_dict(row) if row else account

    async def sync_phone_from_jwt(
        self,
        user_id: str,
        *,
        phone_number: str | None = None,
        verified: bool = False,
    ) -> dict[str, Any]:
        account = await self.ensure_account(user_id)
        if not verified or not phone_number:
            return account
        if account.get("phone_verified_at"):
            return account
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_accounts SET
                    phone_number = COALESCE($2, phone_number),
                    phone_verified_at = COALESCE(phone_verified_at, $3),
                    onboarding_status = CASE
                        WHEN onboarding_status = 'phone_required' THEN 'card_required'
                        ELSE onboarding_status
                    END,
                    updated_at = NOW()
                WHERE user_id = $1
                """,
                user_id,
                phone_number,
                now,
            )
        refreshed = await self.get_account(user_id)
        return refreshed or account

    async def record_check_started(self, user_id: str) -> dict[str, Any]:
        await self.increment_videos_checked_today(user_id)
        account = await self.get_account(user_id)
        if not account:
            raise RuntimeError(f"account not found for {user_id}")
        return account

    async def sync_phone_from_auth(self, auth_user: AuthUser) -> dict[str, Any]:
        account = await self.ensure_account(auth_user.user_id)
        if account.get("phone_verified_at"):
            return account
        phone_confirmed = bool(
            auth_user.phone
            or auth_user.user_metadata.get("phone_verified")
            or auth_user.user_metadata.get("phone_confirmed_at")
        )
        if not phone_confirmed and not auth_user.phone:
            return account

        phone_number = auth_user.phone or account.get("phone_number")
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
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
                auth_user.user_metadata.get("full_name") or auth_user.user_metadata.get("name"),
            )
        refreshed = await self.get_account(auth_user.user_id)
        return refreshed or account

    async def increment_videos_checked_today(self, user_id: str) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_accounts SET
                    videos_checked_today = videos_checked_today + 1,
                    total_videos_checked = total_videos_checked + 1,
                    last_checked_at = NOW(),
                    updated_at = NOW()
                WHERE user_id = $1
                """,
                user_id,
            )

    async def record_result_counters(
        self,
        user_id: str,
        *,
        result_shown: str | None,
    ) -> None:
        if not result_shown:
            return
        total_col: str | None = None
        daily_col: str | None = None
        if result_shown == "Deepfake":
            total_col, daily_col = "total_deepfake_found", "deepfake_found_today"
        elif result_shown == "Real":
            total_col, daily_col = "total_real_found", "real_found_today"
        elif result_shown == "Partial Clean":
            total_col, daily_col = "total_partial_clean", "partial_clean_today"
        elif result_shown == "Not Sure":
            total_col, daily_col = "total_not_sure", "not_sure_today"
        if not total_col:
            return
        async with self._pool.acquire() as conn:
            await conn.execute(
                f"""
                UPDATE public.user_accounts SET
                    {total_col} = {total_col} + 1,
                    {daily_col} = {daily_col} + 1,
                    updated_at = NOW()
                WHERE user_id = $1
                """,
                user_id,
            )

    async def apply_stripe_checkout_completed(
        self,
        *,
        user_id: str,
        stripe_customer_id: str,
        stripe_subscription_id: str | None,
        trial_days: int,
    ) -> None:
        now = datetime.now(tz=UTC)
        trial_end = now + timedelta(days=trial_days) if trial_days > 0 else None
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_accounts SET
                    stripe_customer_id = $2,
                    stripe_subscription_id = COALESCE($3, stripe_subscription_id),
                    card_added_at = COALESCE(card_added_at, $4),
                    trial_started_at = COALESCE(trial_started_at, $4),
                    trial_ends_at = COALESCE($5, trial_ends_at),
                    payment_status = 'trialing',
                    access_status = 'trial',
                    onboarding_status = 'ready',
                    updated_at = NOW()
                WHERE user_id = $1
                """,
                user_id,
                stripe_customer_id,
                stripe_subscription_id,
                now,
                trial_end,
            )

    async def apply_subscription_update(
        self,
        *,
        stripe_customer_id: str,
        stripe_subscription_id: str | None,
        payment_status: str,
        access_status: str,
    ) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_accounts SET
                    stripe_subscription_id = COALESCE($2, stripe_subscription_id),
                    payment_status = $3,
                    access_status = $4,
                    last_payment_checked_at = NOW(),
                    updated_at = NOW()
                WHERE stripe_customer_id = $1
                """,
                stripe_customer_id,
                stripe_subscription_id,
                payment_status,
                access_status,
            )

    async def set_stripe_customer_id(self, user_id: str, customer_id: str) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_accounts
                SET stripe_customer_id = $2, updated_at = NOW()
                WHERE user_id = $1
                """,
                user_id,
                customer_id,
            )
