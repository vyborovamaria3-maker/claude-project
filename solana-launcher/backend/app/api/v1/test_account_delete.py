"""MFA-authorized, durable TEST-only hard-delete authority.

Core owns its credential record, TEST owns its zero-cost DEMO record. The
identity gate stays until both stores attest completion. Nothing can be
silently restored/rebound or deleted by login/handle alone.
"""

import hmac
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, inspect, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.test_local_authority import identity_lock, key_for, payment_history_lock
from app.core.test_local_accounts import (
    canonical_uuid,
    digest,
    expiration,
    utc,
    valid_grant,
    valid_login,
    valid_telegram_id,
)
from app.core.user_access import MAX_GENERATION, protected_account
from app.db.session import get_db
from app.models.auth_log import AuthLog
from app.models.subscription_order import SubscriptionOrder
from app.models.telegram_invite_consent import TelegramInviteConsent, TelegramInviteJob
from app.models.telegram_invite_session import TelegramInviteSession
from app.models.test_local_accounts import TestAccountDeletion as Op
from app.models.test_local_accounts import TestCredentialSync as Ledger
from app.models.test_local_accounts import TestDeletedIdentity
from app.models.user import User
from app.models.web_subscription_order import WebSubscriptionOrder

router = APIRouter()
ALLOWED_AUTH = {
    ("test_credential_sync_created", "telegram-test-bridge"),
    ("password_login", "password"),
    ("account_disabled", "control-center"),
    ("account_enabled", "control-center"),
}
KNOWN_USER_FKS = {
    ("auth_logs", ("user_id",)),
    ("telegram_invite_consents", ("owner_id",)),
    ("telegram_invite_jobs", ("owner_id",)),
    ("telegram_invite_sessions", ("owner_id",)),
    ("web_subscription_orders", ("owner_id",)),
    ("test_credential_syncs", ("user_id",)),
}


class StrictBody(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class DeleteApproval(StrictBody):
    operation_id: str = Field(min_length=36, max_length=36)
    telegram_id: str = Field(min_length=1, max_length=19)
    login: str = Field(min_length=4, max_length=32)
    expires_at: str = Field(min_length=1, max_length=64)
    demo_grant_id: str = Field(min_length=64, max_length=64)
    revoked_generation: int = Field(ge=1, le=MAX_GENERATION)
    operator: str = Field(min_length=1, max_length=255)


class LegacyDeleteApproval(StrictBody):
    operation_id: str = Field(min_length=36, max_length=36)
    telegram_id: str = Field(min_length=1, max_length=19)
    login: str = Field(min_length=4, max_length=32)
    expires_at: str = Field(min_length=1, max_length=64)
    demo_grant_id: str = Field(min_length=64, max_length=64)
    revoked_generation: Literal[0]
    operator: str = Field(min_length=1, max_length=255)


class DeleteIdentity(StrictBody):
    operation_id: str = Field(min_length=36, max_length=36)
    user_id: str = Field(min_length=36, max_length=36)
    telegram_id: str = Field(min_length=1, max_length=19)
    revoked_generation: int = Field(ge=0, le=MAX_GENERATION)
    legacy_grant_digest: str | None = Field(default=None, min_length=64, max_length=64)


class CommitRequest(DeleteIdentity):
    prepare_receipt_id: str = Field(min_length=36, max_length=36)


class FinalizeRequest(DeleteIdentity):
    test_deleted_receipt_id: str = Field(min_length=36, max_length=36)


def admin_key(request: Request) -> frozenset[str]:
    return key_for(request, "delete_admin")


def issuer_key(request: Request) -> frozenset[str]:
    return key_for(request, "delete_issuer")


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store, max-age=0"


def _identity(body: DeleteIdentity) -> tuple[str, str, str]:
    try:
        if (
            not valid_telegram_id(body.telegram_id)
            or (body.revoked_generation == 0 and not valid_grant(body.legacy_grant_digest or ""))
            or (body.revoked_generation > 0 and body.legacy_grant_digest is not None)
        ):
            raise ValueError()
        return canonical_uuid(body.operation_id), canonical_uuid(body.user_id), body.telegram_id
    except ValueError:
        raise HTTPException(422, "Invalid TEST deletion identity") from None


def _binding(request: Request, op_id: str, uid: str, tg: str, gen: int) -> str:
    key = request.app.state.settings.test_account_delete_audit_key.strip().encode()
    return hmac.digest(key, f"test-delete-v1|{op_id}|{uid}|{tg}|{gen}".encode(), "sha256").hex()


def _receipt(op: Op, uid: str) -> dict[str, object]:
    result: dict[str, object] = {
        "operation_id": op.operation_id,
        "user_id": uid,
        "revoked_generation": op.revoked_generation,
        "status": op.state,
    }
    if op.revoked_generation == 0:
        result["legacy_grant_digest"] = op.legacy_grant_digest
    return result


def _match(
    request: Request, op: Op | None, oid: str, uid: str, tg: str, gen: int,
    legacy_grant: str | None = None,
) -> Op:
    if (
        op is None
        or op.operation_id != oid
        or op.revoked_generation != gen
        or op.legacy_grant_digest != legacy_grant
        or (gen == 0 and legacy_grant is None)
        or not hmac.compare_digest(op.binding_digest, _binding(request, oid, uid, tg, gen))
        or (op.state != "completed" and (op.user_id != uid or op.telegram_id != tg))
    ):
        raise HTTPException(409, "TEST deletion operation mismatch")
    return op


async def _locked_account(
    session: AsyncSession, request: Request, uid: str, protected: frozenset[str], gen: int
) -> tuple[User, Ledger]:
    user = await session.scalar(select(User).where(User.id == uid).with_for_update())
    ledger = await session.scalar(select(Ledger).where(Ledger.user_id == uid).with_for_update())
    if user is None or ledger is None:
        raise HTTPException(404, "Verified synced TEST account unavailable")
    if protected_account(
        uid, user.email, user.is_superuser, request.app.state.settings.admin_username, protected
    ):
        raise HTTPException(403, "Protected account")
    if (
        user.is_active is not False
        or user.auth_generation != gen
        or gen < 1
        or user.telegram_id is not None
        or user.wallet_address is not None
        or not user.email
        or user.email.lower() != ledger.login_key
        or not user.hashed_password
        or digest(user.hashed_password) != ledger.credential_digest
        or user.subscription_expires_at is None
        or utc(user.subscription_expires_at) != utc(ledger.entitlement_expires_at)
    ):
        raise HTTPException(409, "Account is not a disabled unchanged TEST-only credential")
    return user, ledger


async def _verify_scope(session: AsyncSession, user: User, ledger: Ledger) -> int:
    # Refuse unknown user references rather than trusting a future CASCADE.
    def catalog(s):
        conn = s.connection()
        i = inspect(conn)
        schema = "public" if conn.dialect.name == "postgresql" else None
        tables = i.get_table_names(schema=schema)
        if len(tables) > 200:
            raise ValueError()
        refs = set()
        for table in tables:
            for fk in i.get_foreign_keys(table, schema=schema):
                if fk.get("referred_table") == "users":
                    refs.add((table, tuple(fk.get("constrained_columns") or ())))
        return refs, "web_subscription_orders" in tables

    try:
        refs, web = await session.run_sync(catalog)
    except (ValueError, SQLAlchemyError):
        raise HTTPException(503, "Core dependency catalog unavailable") from None
    if not refs <= KNOWN_USER_FKS:
        raise HTTPException(409, "Unknown Core dependency; deletion forbidden")
    uid = user.id
    order_count = await session.scalar(
        select(func.count())
        .select_from(SubscriptionOrder)
        .where(
            or_(
                SubscriptionOrder.telegram_user_id == int(ledger.telegram_id),
                func.lower(SubscriptionOrder.login) == ledger.login_key,
            )
        )
    )
    if order_count:
        raise HTTPException(409, "Canonical subscription/order history exists; deletion forbidden")
    if web and await session.scalar(
        select(func.count())
        .select_from(WebSubscriptionOrder)
        .where(WebSubscriptionOrder.owner_id == uid)
    ):
        raise HTTPException(409, "Web payment/order history exists; deletion forbidden")
    for model in (TelegramInviteConsent, TelegramInviteJob, TelegramInviteSession):
        if await session.scalar(
            select(func.count()).select_from(model).where(model.owner_id == uid)
        ):
            raise HTTPException(409, "Invite ownership exists; deletion forbidden")
    other = await session.scalar(
        select(User.id)
        .where(
            User.id != uid,
            or_(func.lower(User.email) == ledger.login_key, User.telegram_id == ledger.telegram_id),
        )
        .limit(1)
    )
    other_auth = await session.scalar(
        select(AuthLog.id)
        .where(
            AuthLog.telegram_id == ledger.telegram_id,
            or_(AuthLog.user_id != uid, AuthLog.user_id.is_(None)),
        )
        .limit(1)
    )
    if other is not None or other_auth is not None:
        raise HTTPException(409, "Conflicting canonical identity; deletion forbidden")
    logs = (
        await session.execute(
            select(AuthLog.event_type, AuthLog.provider).where(AuthLog.user_id == uid).limit(10001)
        )
    ).all()
    if len(logs) > 10000 or any((event, provider) not in ALLOWED_AUTH for event, provider in logs):
        raise HTTPException(409, "Non-TEST authentication history exists; deletion forbidden")
    if (
        sum(
            (event, provider) == ("test_credential_sync_created", "telegram-test-bridge")
            for event, provider in logs
        )
        != 1
    ):
        raise HTTPException(409, "TEST sync provenance missing; deletion forbidden")
    return len(logs)


@router.post("/admin/{user_id}/test-hard-delete")
async def authorize_test_hard_delete(
    user_id: UUID,
    body: DeleteApproval,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(admin_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    _no_store(response)
    uid = str(user_id)
    try:
        oid = canonical_uuid(body.operation_id)
        expiry = expiration(body.expires_at)
        if (
            not valid_telegram_id(body.telegram_id)
            or not valid_grant(body.demo_grant_id)
            or not valid_login(body.login)
        ):
            raise ValueError()
    except ValueError:
        raise HTTPException(422, "Invalid exact TEST scope") from None
    try:
        await payment_history_lock(session)
        await identity_lock(session, uid, body.login, body.telegram_id)
        existing = await session.scalar(select(Op).where(Op.operation_id == oid).with_for_update())
        if existing is not None:
            op = _match(request, existing, oid, uid, body.telegram_id, body.revoked_generation)
            return _receipt(op, uid)
        user, ledger = await _locked_account(
            session, request, uid, protected, body.revoked_generation
        )
        if (
            user.email != body.login
            or ledger.telegram_id != body.telegram_id
            or ledger.demo_grant_id != body.demo_grant_id
            or utc(ledger.entitlement_expires_at) != expiry
        ):
            raise HTTPException(409, "TEST ledger and supplied scope differ")
        await _verify_scope(session, user, ledger)
        pending = await session.scalar(
            select(Op.operation_id)
            .where(
                Op.state != "completed",
                or_(
                    Op.user_id == uid,
                    Op.telegram_id == ledger.telegram_id,
                    Op.login_key == ledger.login_key,
                ),
            )
            .limit(1)
        )
        if pending is not None:
            raise HTTPException(409, "TEST deletion already pending; reconcile")
        op = Op(
            operation_id=oid,
            user_id=uid,
            telegram_id=ledger.telegram_id,
            login_key=ledger.login_key,
            binding_digest=_binding(request, oid, uid, ledger.telegram_id, body.revoked_generation),
            revoked_generation=body.revoked_generation,
            operator=body.operator,
            state="authorized",
            authorized_at=datetime.now(UTC),
        )
        session.add(op)
        await session.commit()
        return _receipt(op, uid)
    except SQLAlchemyError:
        await session.rollback()
        raise HTTPException(503, "TEST deletion authorization not confirmed; reconcile") from None


async def _verify_legacy_absent(
    session: AsyncSession, uid: str, tg: str, login: str, grant: str,
) -> None:
    """No canonical ownership/history may be deleted or relabelled as TEST."""
    if (
        await session.scalar(select(User.id).where(or_(
            User.id == uid, User.telegram_id == tg, func.lower(User.email) == login,
        )).limit(1)) is not None
        or await session.scalar(select(Ledger.user_id).where(or_(
            Ledger.user_id == uid, Ledger.telegram_id == tg, Ledger.login_key == login,
            Ledger.demo_grant_id == grant,
        )).limit(1)) is not None
        or await session.scalar(select(AuthLog.id).where(or_(
            AuthLog.user_id == uid, AuthLog.telegram_id == tg,
        )).limit(1)) is not None
        or await session.scalar(select(SubscriptionOrder.payload).where(or_(
            SubscriptionOrder.telegram_user_id == int(tg),
            func.lower(SubscriptionOrder.login) == login,
        )).limit(1)) is not None
    ):
        raise HTTPException(409, "Canonical identity or history exists; legacy TEST forbidden")
    for model in (TelegramInviteConsent, TelegramInviteJob, TelegramInviteSession):
        if await session.scalar(
            select(func.count()).select_from(model).where(model.owner_id == uid)
        ):
            raise HTTPException(409, "Canonical owner history exists; legacy TEST forbidden")
    def catalog(sync):
        conn = sync.connection()
        i = inspect(conn)
        schema = "public" if conn.dialect.name == "postgresql" else None
        tables = i.get_table_names(schema=schema)
        if len(tables) > 200:
            raise ValueError()
        refs = {(table, tuple(fk.get("constrained_columns") or ()))
                for table in tables for fk in i.get_foreign_keys(table, schema=schema)
                if fk.get("referred_table") == "users"}
        return refs, "web_subscription_orders" in tables
    try:
        refs, web = await session.run_sync(catalog)
    except (ValueError, SQLAlchemyError):
        raise HTTPException(503, "Core dependency catalog unavailable") from None
    if not refs <= KNOWN_USER_FKS:
        raise HTTPException(409, "Unknown Core dependency; legacy TEST forbidden")
    if web and await session.scalar(select(func.count()).select_from(WebSubscriptionOrder).where(
        WebSubscriptionOrder.owner_id == uid,
    )):
        raise HTTPException(409, "Canonical web order exists; legacy TEST forbidden")


@router.post("/admin/test-only/{user_id}/hard-delete")
async def authorize_legacy_test_hard_delete(
    user_id: UUID,
    body: LegacyDeleteApproval,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(admin_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    """Separate Core absence reservation; generation zero is not a revoked account."""
    _no_store(response)
    uid = str(user_id)
    try:
        oid = canonical_uuid(body.operation_id)
        expiration(body.expires_at)
        if not (valid_telegram_id(body.telegram_id) and valid_grant(body.demo_grant_id)
                and valid_login(body.login)):
            raise ValueError()
    except ValueError:
        raise HTTPException(422, "Invalid exact legacy TEST scope") from None
    if protected_account(
        uid, body.login, False, request.app.state.settings.admin_username, protected
    ):
        raise HTTPException(403, "Protected account")
    tg, login, grant = body.telegram_id, body.login.lower(), body.demo_grant_id
    try:
        await payment_history_lock(session)
        await identity_lock(session, uid, login, tg)
        prior = await session.scalar(select(Op).where(Op.operation_id == oid).with_for_update())
        if prior is not None:
            return _receipt(_match(request, prior, oid, uid, tg, 0, grant), uid)
        await _verify_legacy_absent(session, uid, tg, login, grant)
        if await session.scalar(select(TestDeletedIdentity.uuid_digest).where(or_(
            TestDeletedIdentity.uuid_digest == digest(uid),
            TestDeletedIdentity.grant_digest == digest(grant),
        )).limit(1)) is not None:
            raise HTTPException(409, "Deleted TEST identity cannot be reused")
        if await session.scalar(select(Op.operation_id).where(
            Op.state != "completed",
            or_(Op.user_id == uid, Op.telegram_id == tg, Op.login_key == login),
        ).limit(1)) is not None:
            raise HTTPException(409, "TEST deletion already pending; reconcile")
        op = Op(
            operation_id=oid, user_id=uid, telegram_id=tg, login_key=login,
            binding_digest=_binding(request, oid, uid, tg, 0), legacy_grant_digest=grant,
            revoked_generation=0, operator=body.operator, state="authorized",
            authorized_at=datetime.now(UTC),
        )
        session.add(op)
        await session.commit()
        return _receipt(op, uid)
    except SQLAlchemyError:
        await session.rollback()
        raise HTTPException(503, "Legacy TEST reservation not confirmed; reconcile") from None


@router.post("/internal/telegram-test/hard-delete/commit")
async def commit_test_hard_delete(
    body: CommitRequest,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(issuer_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    _no_store(response)
    oid, uid, tg = _identity(body)
    try:
        rid = canonical_uuid(body.prepare_receipt_id)
    except ValueError:
        raise HTTPException(422, "Invalid TEST prepare receipt") from None
    if uid in protected:
        raise HTTPException(403, "Protected account")
    try:
        sqlite = session.get_bind().dialect.name == "sqlite"
        await payment_history_lock(session)
        if sqlite:
            await identity_lock(session, uid, "", tg)
        # Read durable authorization snapshot, then take same identity lock,
        # then re-read locked operation before any Core change.
        snapshot = _match(
            request,
            await session.scalar(select(Op).where(Op.operation_id == oid)),
            oid,
            uid,
            tg,
            body.revoked_generation,
            body.legacy_grant_digest,
        )
        if snapshot.state in {"core_deleted", "completed"}:
            if snapshot.prepare_receipt_id != rid:
                raise HTTPException(409, "TEST prepare receipt mismatch")
            return _receipt(snapshot, uid)
        if snapshot.login_key is None:
            raise HTTPException(409, "TEST deletion scope unavailable; reconcile")
        if not sqlite:
            await identity_lock(session, uid, snapshot.login_key, tg)
        op = _match(
            request,
            await session.scalar(
                select(Op)
                .where(Op.operation_id == oid)
                .with_for_update()
                .execution_options(populate_existing=True)
            ),
            oid,
            uid,
            tg,
            body.revoked_generation,
            body.legacy_grant_digest,
        )
        if op.state in {"core_deleted", "completed"}:
            if op.prepare_receipt_id != rid:
                raise HTTPException(409, "TEST prepare receipt mismatch")
            return _receipt(op, uid)
        if op.state != "authorized":
            raise HTTPException(409, "TEST deletion state changed; reconcile")
        if body.revoked_generation == 0:
            grant = op.legacy_grant_digest
            if grant is None or op.login_key is None:
                raise HTTPException(409, "Legacy TEST reservation unavailable")
            await _verify_legacy_absent(session, uid, tg, op.login_key, grant)
            session.add(TestDeletedIdentity(
                uuid_digest=digest(uid), grant_digest=digest(grant), deleted_at=datetime.now(UTC),
            ))
            op.state = "core_deleted"
            op.prepare_receipt_id = rid
            op.prepared_at = datetime.now(UTC)
            op.core_deleted_at = datetime.now(UTC)
            op.deleted_auth_count = 0
            session.add(AuthLog(
                user_id=None, event_type="test_account_core_deleted", provider="control-center",
                success=True, meta={"operation_id": oid, "scope": "local-legacy-test-demo",
                                    "deleted_auth_count": 0},
            ))
            await session.commit()
            return _receipt(op, uid)
        # Issuer credential attests its durable PREPARE gate + exact scope.
        user, ledger = await _locked_account(
            session, request, uid, protected, body.revoked_generation
        )
        if ledger.telegram_id != tg or ledger.login_key != op.login_key:
            raise HTTPException(409, "TEST ledger changed; reconcile")
        count = await _verify_scope(session, user, ledger)
        removed_logs = await session.execute(delete(AuthLog).where(AuthLog.user_id == uid))
        if getattr(removed_logs, "rowcount", None) != count:
            raise HTTPException(409, "Authentication history changed; deletion forbidden")
        session.add(
            TestDeletedIdentity(
                uuid_digest=digest(uid),
                request_digest=digest(ledger.request_id),
                grant_digest=digest(ledger.demo_grant_id),
                credential_digest=ledger.credential_digest,
                deleted_at=datetime.now(UTC),
            )
        )
        removed_ledger = await session.execute(
            delete(Ledger).where(
                Ledger.user_id == uid, Ledger.telegram_id == tg, Ledger.login_key == op.login_key
            )
        )
        if getattr(removed_ledger, "rowcount", None) != 1:
            raise HTTPException(409, "TEST ledger changed; deletion forbidden")
        removed = await session.execute(
            delete(User)
            .where(
                User.id == uid,
                User.is_active.is_(False),
                User.is_superuser.is_(False),
                User.auth_generation == body.revoked_generation,
                User.telegram_id.is_(None),
                User.wallet_address.is_(None),
            )
            .returning(User.id)
        )
        if removed.scalar_one_or_none() != uid:
            raise HTTPException(409, "Core account state changed; deletion forbidden")
        op.state = "core_deleted"
        op.prepare_receipt_id = rid
        op.prepared_at = datetime.now(UTC)
        op.core_deleted_at = datetime.now(UTC)
        op.deleted_auth_count = count
        session.add(
            AuthLog(
                user_id=None,
                event_type="test_account_core_deleted",
                provider="control-center",
                success=True,
                meta={"operation_id": oid, "scope": "local-test-demo", "deleted_auth_count": count},
            )
        )
        await session.commit()
        return _receipt(op, uid)
    except HTTPException:
        await session.rollback()
        raise
    except SQLAlchemyError:
        await session.rollback()
        raise HTTPException(503, "Core deletion not confirmed; TEST gate remains pending") from None


@router.post("/internal/telegram-test/hard-delete/finalize")
async def finalize_test_hard_delete(
    body: FinalizeRequest,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(issuer_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    _no_store(response)
    oid, uid, tg = _identity(body)
    try:
        rid = canonical_uuid(body.test_deleted_receipt_id)
    except ValueError:
        raise HTTPException(422, "Invalid TEST completion receipt") from None
    if uid in protected:
        raise HTTPException(403, "Protected account")
    try:
        sqlite = session.get_bind().dialect.name == "sqlite"
        await payment_history_lock(session)
        if sqlite:
            await identity_lock(session, uid, "", tg)
        snap = _match(
            request,
            await session.scalar(select(Op).where(Op.operation_id == oid)),
            oid,
            uid,
            tg,
            body.revoked_generation,
            body.legacy_grant_digest,
        )
        if snap.state == "completed":
            if snap.test_deleted_receipt_id != rid:
                raise HTTPException(409, "TEST completion receipt mismatch")
            return _receipt(snap, uid)
        if snap.login_key is None:
            raise HTTPException(409, "TEST deletion scope unavailable; reconcile")
        if not sqlite:
            await identity_lock(session, uid, snap.login_key, tg)
        op = _match(
            request,
            await session.scalar(
                select(Op)
                .where(Op.operation_id == oid)
                .with_for_update()
                .execution_options(populate_existing=True)
            ),
            oid,
            uid,
            tg,
            body.revoked_generation,
            body.legacy_grant_digest,
        )
        if op.state == "completed":
            if op.test_deleted_receipt_id != rid:
                raise HTTPException(409, "TEST completion receipt mismatch")
            return _receipt(op, uid)
        if op.state != "core_deleted" or not op.prepare_receipt_id:
            raise HTTPException(409, "Core deletion not committed; TEST gate must stay pending")
        if (
            await session.scalar(select(User.id).where(User.id == uid)) is not None
            or await session.scalar(select(Ledger.user_id).where(Ledger.user_id == uid)) is not None
        ):
            raise HTTPException(409, "Core account not absent; TEST gate must remain")
        if body.revoked_generation == 0:
            if op.login_key is None or op.legacy_grant_digest is None:
                raise HTTPException(409, "Legacy TEST reservation unavailable")
            await _verify_legacy_absent(session, uid, tg, op.login_key, op.legacy_grant_digest)
            tombstone = await session.get(TestDeletedIdentity, digest(uid))
            if tombstone is None or tombstone.grant_digest != digest(op.legacy_grant_digest):
                raise HTTPException(409, "Legacy TEST revocation tombstone unavailable")
        # Signed issuer service attests TEST rows removed and its gate still
        # pending. Only now release Core gate and erase raw identity.
        op.state = "completed"
        op.test_deleted_receipt_id = rid
        op.completed_at = datetime.now(UTC)
        op.user_id = None
        op.telegram_id = None
        op.login_key = None
        session.add(
            AuthLog(
                user_id=None,
                event_type="test_account_deletion_finalized",
                provider="control-center",
                success=True,
                meta={"operation_id": oid, "scope": "local-test-demo"},
            )
        )
        await session.commit()
        return _receipt(op, uid)
    except HTTPException:
        await session.rollback()
        raise
    except SQLAlchemyError:
        await session.rollback()
        raise HTTPException(503, "TEST deletion finalization not confirmed; reconcile") from None


@router.post("/internal/telegram-test/hard-delete/status")
async def test_hard_delete_status(
    body: DeleteIdentity,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(issuer_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    _no_store(response)
    oid, uid, tg = _identity(body)
    if uid in protected:
        raise HTTPException(403, "Protected account")
    try:
        op = _match(
            request,
            await session.scalar(select(Op).where(Op.operation_id == oid)),
            oid,
            uid,
            tg,
            body.revoked_generation,
            body.legacy_grant_digest,
        )
        return _receipt(op, uid)
    except SQLAlchemyError:
        raise HTTPException(503, "TEST deletion status unavailable") from None


@router.get("/admin/test-hard-delete/{operation_id}/status")
async def admin_delete_status(
    operation_id: UUID,
    request: Request,
    response: Response,
    protected: frozenset[str] = Depends(admin_key),
    session: AsyncSession = Depends(get_db),
) -> dict[str, object]:
    """Opaque operation status only; remains usable after account row is gone."""
    _no_store(response)
    del request, protected
    try:
        op = await session.scalar(select(Op).where(Op.operation_id == str(operation_id)))
        if op is None:
            raise HTTPException(404, "TEST deletion operation unavailable")
        return {
            "operation_id": op.operation_id,
            "status": op.state,
            "revoked_generation": op.revoked_generation,
        }
    except SQLAlchemyError:
        raise HTTPException(503, "TEST deletion status unavailable") from None
