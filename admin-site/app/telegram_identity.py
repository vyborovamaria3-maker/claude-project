"""Evidence-bound display of stored public Telegram usernames, never login aliases."""

from __future__ import annotations

import re
from typing import Any
from uuid import UUID

from .user_access_policy import CORE_TABLE, canonical_source

MAX_IDENTITIES = 2000
Identity = tuple[str, str]


def public_handle(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    handle = value.removeprefix("@")
    if not re.fullmatch(r"[A-Za-z0-9_]{1,32}", handle):
        return None
    return handle


def _identity(user_id: object, telegram_id: object) -> Identity | None:
    try:
        uid = str(UUID(str(user_id)))
    except (ValueError, TypeError):
        return None
    if isinstance(telegram_id, bool) or not isinstance(telegram_id, (str, int)):
        return None
    tid = str(telegram_id)
    if not re.fullmatch(r"[1-9][0-9]{0,15}", tid):
        return None
    return (uid, tid)


def _canonical_row_identity(row: dict[str, Any]) -> Identity | None:
    return _identity(row.get("id"), row.get("telegram_id"))


def confirmed_telegram_handles(
    source: Any, table: str, rows: list[dict[str, Any]],
) -> dict[Identity, str | None]:
    """Read only the newest successful signed event for candidate canonical identities."""
    if not canonical_source(source) or table != CORE_TABLE:
        return {}
    identities = {
        identity for row in rows
        if (identity := _canonical_row_identity(row)) is not None
    }
    if not identities or len(identities) > MAX_IDENTITIES:
        return {}
    user_ids = [UUID(uid) for uid in sorted({uid for uid, _ in identities})]
    try:
        with source.connect() as db:
            records = db.execute(
                """SELECT DISTINCT ON (user_id, telegram_id)
                       user_id, telegram_id,
                       meta->>'telegram_identity_source' AS identity_source,
                       meta->>'telegram_username' AS telegram_username
                   FROM public.auth_logs
                   WHERE user_id = ANY(%s::uuid[])
                     AND provider = 'telegram' AND success IS TRUE
                     AND event_type IN ('telegram_login', 'link_telegram')
                     AND telegram_id IS NOT NULL
                   ORDER BY user_id, telegram_id, created_at DESC, id DESC""",
                (user_ids,),
            ).fetchall()
    except Exception:
        # Legacy or restricted sources without exact proof remain unverified.
        return {}
    result: dict[Identity, str | None] = {}
    seen: set[Identity] = set()
    for record in records:
        identity = _identity(record.get("user_id"), record.get("telegram_id"))
        if identity not in identities or identity in seen:
            continue
        seen.add(identity)
        if record.get("identity_source") == "signed_init_data":
            result[identity] = public_handle(record.get("telegram_username"))
    return result


def display_telegram_identity(
    source: Any, table: str, row: dict[str, Any],
    proofs: dict[Identity, str | None] | None = None,
) -> dict[str, str | None]:
    # Generic username/login/email is never a Telegram provider field.
    provider_field = row.get("telegram_username")
    if not canonical_source(source) and table in {"users", "telegram_users", "app_users"}:
        provider_field = provider_field or row.get("telegramUsername")
    stored = public_handle(provider_field)
    fixture = any(
        row.get(field) == "synthetic_local_fixture"
        for field in ("origin", "identity_source", "telegram_identity_source", "auth_origin", "provenance", "source")
    )
    if fixture:
        return {"telegram_username": None, "telegram_username_state": "test_fixture"}
    if source.config.id == "telegram-test":
        # A TEST display projection is not a canonical identity mapping.
        # It may only be enriched by a separately verified exact association.
        return {
            "telegram_username": None,
            "telegram_username_state": "test_unverified" if stored else "test_missing",
        }
    if canonical_source(source) and table == CORE_TABLE:
        identity = _canonical_row_identity(row)
        confirmed = (proofs or {}).get(identity)
        if stored and confirmed and stored.casefold() == confirmed.casefold():
            return {
                "telegram_username": "@" + confirmed,
                "telegram_username_state": "verified",
            }
    return {
        "telegram_username": None,
        "telegram_username_state": "unverified" if stored else "missing",
    }
