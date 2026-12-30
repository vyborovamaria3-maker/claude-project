"""Shared scoped authentication and transaction locking for local TEST only."""

import hmac
import os

from fastapi import HTTPException, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.test_local_accounts import local_scope, lock_keys
from app.core.user_access import protected_ids

KEY_FIELDS = {
    "sync": ("test_credential_sync_key", "X-Test-Credential-Sync-Key"),
    "delete_admin": ("test_account_delete_admin_key", "X-Test-Account-Delete-Admin-Key"),
    "delete_issuer": ("test_account_delete_issuer_key", "X-Test-Account-Delete-Issuer-Key"),
}
GENERAL_FIELDS = (
    "secret_key",
    "admin_session_secret",
    "admin_password",
    "backend_api_key",
    "subscription_internal_key",
    "subscription_admin_key",
    "subscription_password_encryption_key",
    "tginvite_internal_key",
    "tginvite_session_encryption_key",
    "tginvite_consent_webhook_secret",
    "tginvite_consent_hmac_key",
    "telegram_bot_token",
    "user_access_admin_key",
)
DELETE_FIELDS = (
    "test_account_delete_admin_key",
    "test_account_delete_issuer_key",
    "test_account_delete_audit_key",
)
ALL_SCOPED_FIELDS = (*GENERAL_FIELDS, "test_credential_sync_key", *DELETE_FIELDS)
ENV_RESERVED = ("KOL_INTERNAL_KEY", "POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_KEY")


def _reserved(settings: Settings, fields: tuple[str, ...]) -> set[str]:
    return {str(getattr(settings, name, "") or "").strip() for name in fields} | {
        os.getenv(name, "").strip() for name in ENV_RESERVED
    }


def key_for(request: Request, role: str) -> frozenset[str]:
    s: Settings = request.app.state.settings
    field, header = KEY_FIELDS[role]
    value = str(getattr(s, field) or "").strip()
    other = _reserved(s, tuple(name for name in ALL_SCOPED_FIELDS if name != field))
    database_ok = s.database_url.startswith("postgresql") or (
        s.environment.lower() == "test" and s.database_url.startswith("sqlite")
    )
    if (
        s.debug
        or not database_ok
        or not local_scope(s.test_local_control_scope, s.frontend_url)
        or not 32 <= len(value) <= 512
        or value in other
    ):
        raise HTTPException(503, "Local TEST account operation is not configured")
    if role.startswith("delete"):
        delete_keys = [str(getattr(s, name)).strip() for name in DELETE_FIELDS]
        reserved = _reserved(s, (*GENERAL_FIELDS, "test_credential_sync_key"))
        if (
            any(not 32 <= len(x) <= 512 or x in reserved for x in delete_keys)
            or len(set(delete_keys)) != 3
        ):
            raise HTTPException(503, "Local TEST deletion is not configured")
    supplied = request.headers.get(header, "")
    if len(supplied) > 512 or not hmac.compare_digest(supplied.encode(), value.encode()):
        raise HTTPException(403, "Local TEST account operation forbidden")
    try:
        return protected_ids(s.user_access_protected_ids)
    except ValueError:
        raise HTTPException(503, "Local TEST account operation is not configured") from None


async def identity_lock(session: AsyncSession, uid: str, login: str, tg: str) -> None:
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        for key in lock_keys(uid, login, tg):
            await session.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:key,0))"),
                {"key": "potapoff-test-account:" + key},
            )
    elif dialect == "sqlite":
        # Direct SQLite test writer serializes gate checks and inserts.
        await session.execute(text("BEGIN IMMEDIATE"))
    else:
        raise HTTPException(503, "TEST identity gate is unavailable")


async def payment_history_lock(session: AsyncSession) -> None:
    """Prevent a canonical order writer racing this narrow local TEST mutation."""
    if session.get_bind().dialect.name == "postgresql":
        await session.execute(text("LOCK TABLE subscription_orders IN SHARE MODE"))
