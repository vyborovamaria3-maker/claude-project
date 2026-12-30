"""Internal Control Center access management. Never use a general backend key."""

from __future__ import annotations

import hmac
import os
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.user_access import MAX_GENERATION, protected_account, protected_ids
from app.db.session import get_db
from app.models.auth_log import AuthLog
from app.models.test_local_accounts import TestAccountDeletion
from app.models.user import User

router = APIRouter()


class AccessMutation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    active: bool
    expected_active: bool
    expected_generation: int = Field(ge=0, le=MAX_GENERATION)
    operator: str = Field(min_length=1, max_length=255)


def access_admin(request: Request) -> frozenset[str]:
    settings: Settings = request.app.state.settings
    key = settings.user_access_admin_key.strip()
    other_keys = {
        settings.secret_key.strip(),
        settings.admin_session_secret.strip(),
        settings.admin_password.strip(),
        settings.backend_api_key.strip(),
        settings.subscription_internal_key.strip(),
        settings.subscription_admin_key.strip(),
        settings.subscription_password_encryption_key.strip(),
        settings.tginvite_internal_key.strip(),
        settings.tginvite_session_encryption_key.strip(),
        settings.tginvite_consent_webhook_secret.strip(),
        settings.tginvite_consent_hmac_key.strip(),
        settings.telegram_bot_token.strip(),
        os.getenv("KOL_INTERNAL_KEY", "").strip(),
        os.getenv("POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_KEY", "").strip(),
    }
    if not 32 <= len(key) <= 512 or key in other_keys:
        raise HTTPException(503, "Account access management is not configured")
    supplied = request.headers.get("X-User-Access-Admin-Key", "")
    if len(supplied) > 512 or not hmac.compare_digest(supplied.encode(), key.encode()):
        raise HTTPException(403, "Account access management forbidden")
    try:
        return protected_ids(settings.user_access_protected_ids)
    except ValueError:
        raise HTTPException(503, "Account access management is not configured") from None


@router.put("/admin/{user_id}/access")
async def set_user_access(
    user_id: UUID,
    body: AccessMutation,
    request: Request,
    protected: frozenset[str] = Depends(access_admin),
    session: AsyncSession = Depends(get_db),
) -> dict[str, bool | str | int]:
    uid = str(user_id)
    settings: Settings = request.app.state.settings
    user = await session.scalar(select(User).where(User.id == uid).with_for_update())
    if user is None:
        raise HTTPException(404, "Account not found")
    if protected_account(uid, user.email, user.is_superuser, settings.admin_username, protected):
        raise HTTPException(403, "Protected account")
    if user.auth_generation != body.expected_generation or user.is_active != body.expected_active:
        raise HTTPException(409, "Account state changed; refresh")
    # Pending durable TEST deletion may not be silently restored. The DB
    # trigger is the independent backstop even if the feature is later off.
    if body.active and settings.test_local_control_scope == "local-telegram-test":
        try:
            pending = await session.scalar(
                select(TestAccountDeletion.operation_id)
                .where(TestAccountDeletion.user_id == uid, TestAccountDeletion.state != "completed")
                .limit(1)
            )
        except SQLAlchemyError:
            await session.rollback()
            raise HTTPException(503, "TEST deletion state unavailable; restore denied") from None
        if pending is not None:
            raise HTTPException(409, "TEST deletion pending; restore denied")
    if user.is_active == body.active:
        return {
            "id": uid,
            "active": body.active,
            "generation": body.expected_generation,
            "changed": False,
        }
    if user.auth_generation >= MAX_GENERATION:
        raise HTTPException(409, "Account generation limit reached")

    # The lock serializes ordinary PostgreSQL writers; the exact CAS also
    # fails closed against a stale competing mutation on other engines.
    now = datetime.now(UTC)
    generation = user.auth_generation + 1
    try:
        result = await session.execute(
            update(User)
            .where(
                User.id == uid,
                User.is_superuser.is_(False),
                User.email == user.email,
                User.is_active.is_(body.expected_active),
                User.auth_generation == body.expected_generation,
            )
            .values(
                is_active=body.active,
                auth_generation=generation,
                nonce=None,
                nonce_expires_at=None,
                updated_at=now,
            )
            .returning(User.id)
        )
    except SQLAlchemyError:
        await session.rollback()
        raise HTTPException(
            409, "Account state changed or protected by pending deletion; refresh"
        ) from None
    if result.scalar_one_or_none() != uid:
        await session.rollback()
        raise HTTPException(409, "Account state changed; refresh")
    # Same transaction as state change. No password, nonce, session, IP,
    # Telegram identifier or tokens recorded by this operation.
    session.add(
        AuthLog(
            user_id=uid,
            event_type="account_enabled" if body.active else "account_disabled",
            provider="control-center",
            success=True,
            meta={"operator": body.operator, "generation": generation},
        )
    )
    await session.commit()
    return {"id": uid, "active": body.active, "generation": generation, "changed": True}
