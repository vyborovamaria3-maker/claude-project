"""Opt-in local TEST signup sync; never overwrite or restore existing accounts."""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.test_local_authority import identity_lock, key_for, payment_history_lock
from app.core.test_local_accounts import (
    canonical_uuid,
    digest,
    expiration,
    fresh_proof,
    utc,
    valid_entitlement,
    valid_grant,
    valid_hash,
    valid_login,
    valid_telegram_id,
)
from app.core.user_access import protected_account
from app.db.session import get_db
from app.models.auth_log import AuthLog
from app.models.subscription_order import SubscriptionOrder
from app.models.test_local_accounts import (
    TestAccountDeletion,
    TestCredentialSync,
    TestDeletedIdentity,
)
from app.models.user import User

router = APIRouter()


class Identity(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    request_id: str = Field(min_length=36, max_length=36)
    user_id: str = Field(min_length=36, max_length=36)
    telegram_id: str = Field(min_length=1, max_length=19)


class SyncRequest(Identity):
    login: str = Field(min_length=4, max_length=32)
    expires_at: str = Field(min_length=1, max_length=64)
    password_hash: SecretStr
    demo_grant_id: str = Field(min_length=64, max_length=64)
    proof_timestamp: int


def sync_key(request: Request) -> frozenset[str]:
    return key_for(request, "sync")


def _identity(body: Identity) -> tuple[str, str, str]:
    try:
        rid, uid = canonical_uuid(body.request_id), canonical_uuid(body.user_id)
        if not valid_telegram_id(body.telegram_id):
            raise ValueError()
        return rid, uid, body.telegram_id
    except ValueError:
        raise HTTPException(422, "Invalid TEST identity") from None


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store, max-age=0"


def _matches(user: User, row: TestCredentialSync) -> bool:
    return (
        user.id == row.user_id
        and user.is_active is True
        and user.is_superuser is False
        and user.auth_generation == 0
        and user.telegram_id is None
        and user.wallet_address is None
        and user.email is not None
        and user.email.lower() == row.login_key
        and user.hashed_password is not None
        and digest(user.hashed_password) == row.credential_digest
        and user.subscription_expires_at is not None
        and utc(user.subscription_expires_at) == utc(row.entitlement_expires_at)
        and utc(row.entitlement_expires_at) > datetime.now(UTC)
    )


def _receipt(user: User, row: TestCredentialSync, status: str) -> dict[str, object]:
    return {
        "request_id": row.request_id,
        "user_id": row.user_id,
        "status": status,
        "generation": 0,
        "login": user.email,
        "expires_at": utc(row.entitlement_expires_at).isoformat(),
    }


async def _gate(session: AsyncSession, uid: str, login_key: str, tg: str) -> None:
    pending = await session.scalar(
        select(TestAccountDeletion.operation_id)
        .where(
            TestAccountDeletion.state != "completed",
            or_(
                TestAccountDeletion.user_id == uid,
                TestAccountDeletion.login_key == login_key,
                TestAccountDeletion.telegram_id == tg,
            ),
        )
        .limit(1)
    )
    if pending is not None:
        raise HTTPException(409, "TEST account deletion pending; reconcile")


async def _no_canonical_order(session: AsyncSession, tg: str, login_key: str) -> None:
    existing = await session.scalar(
        select(SubscriptionOrder.payload)
        .where(
            or_(
                SubscriptionOrder.telegram_user_id == int(tg),
                func.lower(SubscriptionOrder.login) == login_key,
            )
        )
        .limit(1)
    )
    if existing is not None:
        raise HTTPException(409, "Canonical order history exists; TEST sync forbidden")


@router.post("/internal/telegram-test/credential-sync")
async def sync_test_credential(
    body: SyncRequest,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(sync_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    _no_store(response)
    rid, uid, tg = _identity(body)
    now = datetime.now(UTC)
    try:
        expires = expiration(body.expires_at)
    except ValueError:
        raise HTTPException(422, "Invalid TEST entitlement") from None
    hashed = body.password_hash.get_secret_value()
    login = body.login
    admin = request.app.state.settings.admin_username
    if (
        not valid_login(login)
        or not valid_hash(hashed)
        or not valid_grant(body.demo_grant_id)
        or not fresh_proof(body.proof_timestamp, now)
        or not valid_entitlement(expires, now)
        or protected_account(uid, login, False, admin, protected)
    ):
        raise HTTPException(403, "TEST proof, credential or entitlement rejected")
    login_key = login.lower()
    hash_digest = digest(hashed)
    try:
        # Same advisory lock keys as DB trigger and deletion authority.
        await identity_lock(session, uid, login, tg)
        await payment_history_lock(session)
        await _gate(session, uid, login_key, tg)
        await _no_canonical_order(session, tg, login_key)
        tombstone = await session.scalar(
            select(TestDeletedIdentity.uuid_digest)
            .where(
                or_(
                    TestDeletedIdentity.uuid_digest == digest(uid),
                    TestDeletedIdentity.request_digest == digest(rid),
                    TestDeletedIdentity.grant_digest == digest(body.demo_grant_id),
                    TestDeletedIdentity.credential_digest == hash_digest,
                )
            )
            .limit(1)
        )
        if tombstone is not None:
            raise HTTPException(409, "Deleted TEST credential or identity cannot be reused")
        existing = await session.scalar(
            select(TestCredentialSync).where(TestCredentialSync.request_id == rid).with_for_update()
        )
        if existing is not None:
            user = await session.scalar(select(User).where(User.id == uid).with_for_update())
            if (
                existing.user_id != uid
                or existing.telegram_id != tg
                or existing.login_key != login_key
                or existing.demo_grant_id != body.demo_grant_id
                or existing.credential_digest != hash_digest
                or utc(existing.entitlement_expires_at) != expires
                or user is None
                or user.email != login
                or not _matches(user, existing)
            ):
                raise HTTPException(
                    409, "Committed TEST credential/account changed; do not overwrite"
                )
            return _receipt(user, existing, "already_committed")
        ledger_conflict = await session.scalar(
            select(TestCredentialSync.request_id)
            .where(
                or_(
                    TestCredentialSync.user_id == uid,
                    TestCredentialSync.telegram_id == tg,
                    TestCredentialSync.login_key == login_key,
                    TestCredentialSync.demo_grant_id == body.demo_grant_id,
                )
            )
            .limit(1)
        )
        user_conflict = await session.scalar(
            select(User.id)
            .where(
                or_(
                    User.id == uid,
                    func.lower(User.email) == login_key,
                    User.telegram_id == tg,
                )
            )
            .limit(1)
        )
        if ledger_conflict is not None or user_conflict is not None:
            raise HTTPException(409, "Existing account or TEST grant conflict; no overwrite")
        user = User(
            id=uid,
            email=login,
            hashed_password=hashed,
            subscription_expires_at=expires,
            is_active=True,
            is_superuser=False,
            auth_generation=0,
            telegram_id=None,
        )
        session.add(user)
        await session.flush()  # trigger validates pending gate before creating ledger
        row = TestCredentialSync(
            request_id=rid,
            user_id=uid,
            telegram_id=tg,
            login_key=login_key,
            demo_grant_id=body.demo_grant_id,
            credential_digest=hash_digest,
            entitlement_expires_at=expires,
            created_at=now,
        )
        session.add(row)
        session.add(
            AuthLog(
                user_id=uid,
                event_type="test_credential_sync_created",
                provider="telegram-test-bridge",
                success=True,
                meta={"request_id": rid, "generation": 0},
            )
        )
        await session.commit()
        return _receipt(user, row, "committed")
    except SQLAlchemyError:
        await session.rollback()
        # Do not log SQL parameters; may contain a password hash.
        raise HTTPException(
            503, "TEST credential sync not confirmed; reconcile exact request"
        ) from None


@router.post("/internal/telegram-test/credential-sync/status")
async def sync_status(
    body: Identity,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(sync_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    _no_store(response)
    rid, uid, tg = _identity(body)
    if uid in protected:
        raise HTTPException(403, "Protected account")
    try:
        row = await session.scalar(
            select(TestCredentialSync).where(TestCredentialSync.request_id == rid)
        )
        if row is None or row.user_id != uid or row.telegram_id != tg:
            raise HTTPException(404, "TEST sync receipt unavailable")
        await _gate(session, uid, row.login_key, tg)
        await _no_canonical_order(session, tg, row.login_key)
        user = await session.scalar(select(User).where(User.id == uid))
        if user is None or not _matches(user, row):
            raise HTTPException(409, "Committed TEST account changed; do not deliver credential")
        return _receipt(user, row, "already_committed")
    except SQLAlchemyError:
        raise HTTPException(503, "TEST credential sync status unavailable") from None
