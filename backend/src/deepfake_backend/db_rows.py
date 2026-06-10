from __future__ import annotations

import json
from datetime import date
from typing import Any

import asyncpg


def row_to_check_first_dict(record: asyncpg.Record) -> dict[str, Any]:
    d = dict(record)
    cr = d.get("checked_ranges")
    if isinstance(cr, str):
        d["checked_ranges"] = json.loads(cr)
    elif cr is None:
        d["checked_ranges"] = []
    der = d.get("deepfake_evidence_range")
    if isinstance(der, str):
        d["deepfake_evidence_range"] = json.loads(der)
    for key in ("video_length_seconds", "deepfake_found_at_second", "confidence_score"):
        if d.get(key) is not None:
            d[key] = float(d[key])
    for key in ("first_checked_at", "last_checked_at", "last_searched_at"):
        if d.get(key) is not None and hasattr(d[key], "isoformat"):
            d[key] = d[key].isoformat()
    return d


def row_to_session_dict(record: asyncpg.Record) -> dict[str, Any]:
    d = dict(record)
    for key in ("started_at", "ended_at", "created_at"):
        val = d.get(key)
        if val is not None and hasattr(val, "isoformat"):
            d[key] = val.isoformat()
    for key in ("checked_from_second", "checked_to_second"):
        if d.get(key) is not None:
            d[key] = float(d[key])
    return d


def row_to_account_dict(record: asyncpg.Record) -> dict[str, Any]:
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


check_first_row_to_dict = row_to_check_first_dict
session_row_to_dict = row_to_session_dict
account_row_to_dict = row_to_account_dict
