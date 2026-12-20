from __future__ import annotations

import hmac
import secrets
from datetime import UTC
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.session import get_db
from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_order_audit_event import SubscriptionOrderAuditEvent
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.subscription_settings import SubscriptionSettings
from app.models.user import User
from app.schemas.subscription import (
    SubscriptionOrderComplete,
    SubscriptionOrderCreate,
    SubscriptionOrderRead,
    SubscriptionOrderRecover,
    SubscriptionOrderAuditEventRead,
    SubscriptionPaymentEvidenceCreate,
    SubscriptionPaymentEvidenceRead,
    SubscriptionSettingsRead,
    SubscriptionSettingsUpdate,
)
from app.services.subscriptions import (
    SubscriptionConflictError,
    SubscriptionPasswordError,
    complete_subscription_order,
    create_subscription_order,
    decrypt_order_password,
    get_subscription_order,
    get_subscription_settings,
    record_subscription_payment_evidence,
)

router = APIRouter()


def _key_matches(supplied: str, expected: str) -> bool:
    return bool(expected) and hmac.compare_digest(supplied.encode(), expected.encode())


def _require_checkout_access(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    supplied = request.headers.get("X-API-Key", "")
    if not _key_matches(supplied, settings.subscription_internal_key):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid API key")
    return settings


def _require_settings_read_access(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    supplied = request.headers.get("X-API-Key", "")
    if not (
        _key_matches(supplied, settings.subscription_internal_key)
        or _key_matches(supplied, settings.subscription_admin_key)
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid API key")
    return settings


def _require_admin_access(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    supplied = request.headers.get("X-API-Key", "")
    if not _key_matches(supplied, settings.subscription_admin_key):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid API key")
    return settings


def _password_encryption_key(settings: Settings) -> str:
    return settings.subscription_password_encryption_key.strip() or settings.secret_key


def _settings_response(settings: SubscriptionSettings) -> SubscriptionSettingsRead:
    return SubscriptionSettingsRead(
        monthly_price_sol=settings.monthly_price_sol,
        monthly_price_usdt=settings.monthly_price_usdt,
        free_demo_enabled=settings.free_demo_enabled,
        demo_days=settings.demo_days,
        solana_recipient_wallet=settings.solana_recipient_wallet,
    )


async def _subscription_expiry(session: AsyncSession, order: SubscriptionOrder):
    if order.status != "paid":
        return None
    result = await session.execute(
        select(User.subscription_expires_at).where(User.telegram_id == str(order.telegram_user_id))
    )
    return result.scalar_one_or_none()


async def _as_response(
    session: AsyncSession,
    order: SubscriptionOrder,
    *,
    settings: Settings,
    already_paid: bool = False,
    password: str | None = None,
) -> SubscriptionOrderRead:
    if order.status == "paid":
        owner_result = await session.execute(
            select(User)
            .where(User.telegram_id == str(order.telegram_user_id))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        owner = owner_result.scalar_one_or_none()
        if owner is None or not owner.is_active:
            raise SubscriptionConflictError(
                "Paid subscription belongs to a disabled or missing account"
            )
        if password is None:
            password = decrypt_order_password(
                order.password_ciphertext,
                _password_encryption_key(settings),
                legacy_encryption_key=settings.secret_key,
            )
    return SubscriptionOrderRead(
        payload=order.payload,
        telegram_user_id=order.telegram_user_id,
        username=order.username,
        login=order.login,
        currency=order.currency,
        total_amount=order.total_amount,
        access_days=order.access_days,
        status=order.status,
        password=password,
        recipient_wallet=order.recipient_wallet,
        payment_reference=order.payment_reference,
        payment_url=order.payment_url,
        payment_signature=order.payment_signature,
        created_at=order.created_at,
        updated_at=order.updated_at,
        expires_at=order.expires_at,
        paid_at=order.paid_at,
        subscription_expires_at=await _subscription_expiry(session, order),
        already_paid=already_paid,
    )


@router.get("/settings", response_model=SubscriptionSettingsRead)
async def read_settings(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionSettingsRead:
    _require_settings_read_access(request)
    settings = await get_subscription_settings(session)
    return _settings_response(settings)


@router.put("/settings", response_model=SubscriptionSettingsRead)
async def update_settings(
    body: SubscriptionSettingsUpdate,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionSettingsRead:
    _require_admin_access(request)

    # Ensure the singleton row exists, then lock it so concurrent admin writes
    # cannot silently interleave field-by-field updates.
    await get_subscription_settings(session)
    result = await session.execute(
        select(SubscriptionSettings).where(SubscriptionSettings.id == 1).with_for_update()
    )
    settings = result.scalar_one()

    try:
        settings.monthly_price_sol = body.monthly_price_sol
        settings.monthly_price_usdt = body.monthly_price_usdt
        settings.free_demo_enabled = body.free_demo_enabled
        settings.demo_days = body.demo_days
        settings.solana_recipient_wallet = body.solana_recipient_wallet
        await session.commit()
    except ValueError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    await session.refresh(settings)
    return _settings_response(settings)


@router.post("/orders", response_model=SubscriptionOrderRead, status_code=status.HTTP_201_CREATED)
async def create_order(
    request: Request,
    payload: SubscriptionOrderCreate,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionOrderRead:
    settings = _require_checkout_access(request)
    try:
        order = await create_subscription_order(session, payload)
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    try:
        return await _as_response(session, order, settings=settings)
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.get("/orders/{payload}", response_model=SubscriptionOrderRead)
async def read_order(
    payload: str,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionOrderRead:
    settings = _require_checkout_access(request)
    order = await get_subscription_order(session, payload)
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Subscription order not found",
        )
    try:
        return await _as_response(session, order, settings=settings)
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except SubscriptionPasswordError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


@router.post("/orders/{payload}/complete", response_model=SubscriptionOrderRead)
async def complete_order(
    payload: str,
    body: SubscriptionOrderComplete,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionOrderRead:
    settings = _require_checkout_access(request)
    try:
        order, password, _expires_at, already_paid = await complete_subscription_order(
            session,
            payload,
            body,
            encryption_key=_password_encryption_key(settings),
            legacy_encryption_key=settings.secret_key,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except SubscriptionPasswordError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc
    try:
        return await _as_response(
            session,
            order,
            settings=settings,
            already_paid=already_paid,
            password=password,
        )
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


def _payment_evidence_response(
    evidence: SubscriptionPaymentEvidence, order: SubscriptionOrder,
) -> SubscriptionPaymentEvidenceRead:
    expires_at = order.expires_at
    if expires_at is not None and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    expiry_timestamp = int(expires_at.timestamp()) if expires_at is not None else None

    return SubscriptionPaymentEvidenceRead(
        order_payload=evidence.order_payload,
        payment_signature=evidence.payment_signature,
        observed_at=evidence.observed_at,
        order_status=order.status,
        currency=order.currency,
        total_amount=order.total_amount,
        settled=order.status == "paid" and order.payment_signature == evidence.payment_signature,
        block_time=evidence.block_time,
        slot=evidence.slot,
        after_checkout_expiry=(
            evidence.block_time is not None
            and expiry_timestamp is not None
            and evidence.block_time > expiry_timestamp
        ),
    )


@router.post("/orders/{payload}/recover", response_model=SubscriptionOrderRead)
async def recover_expired_order(
    payload: str,
    body: SubscriptionOrderRecover,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionOrderRead:
    """Admin-only recovery for a timely finalized payment on an expired checkout."""
    settings = _require_admin_access(request)
    recovery_password = secrets.token_urlsafe(24)
    try:
        order, password, _expires_at, already_paid = await complete_subscription_order(
            session,
            payload,
            SubscriptionOrderComplete(
                password=recovery_password,
                payment_signature=body.payment_signature,
            ),
            encryption_key=_password_encryption_key(settings),
            legacy_encryption_key=settings.secret_key,
            allow_expired_verified_evidence=True,
        )
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except SubscriptionPasswordError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc

    try:
        return await _as_response(
            session,
            order,
            settings=settings,
            already_paid=already_paid,
            password=password,
        )
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.get(
    "/orders/{payload}/audit-events",
    response_model=list[SubscriptionOrderAuditEventRead],
)
async def list_order_audit_events(
    payload: str,
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=10000),
    session: AsyncSession = Depends(get_db),
) -> list[SubscriptionOrderAuditEventRead]:
    _require_admin_access(request)
    exists = await session.scalar(
        select(SubscriptionOrder.payload).where(SubscriptionOrder.payload == payload)
    )
    if exists is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Subscription order not found",
        )
    result = await session.scalars(
        select(SubscriptionOrderAuditEvent)
        .where(SubscriptionOrderAuditEvent.order_payload == payload)
        .order_by(
            SubscriptionOrderAuditEvent.created_at.desc(),
            SubscriptionOrderAuditEvent.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    )
    return [
        SubscriptionOrderAuditEventRead(
            id=event.id,
            order_payload=event.order_payload,
            event_type=event.event_type,
            actor=event.actor,
            payment_signature=event.payment_signature,
            block_time=event.block_time,
            slot=event.slot,
            created_at=event.created_at,
        )
        for event in result.all()
    ]


@router.post("/orders/{payload}/payment-evidence", response_model=SubscriptionPaymentEvidenceRead)
async def record_payment_evidence(
    payload: str,
    body: SubscriptionPaymentEvidenceCreate,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> SubscriptionPaymentEvidenceRead:
    # Only the trusted server-side verifier may report evidence. This endpoint
    # deliberately does not grant access, reopen orders, or issue refunds.
    _require_checkout_access(request)
    try:
        evidence, order = await record_subscription_payment_evidence(
            session,
            payload,
            body.payment_signature,
            block_time=body.block_time,
            slot=body.slot,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except SubscriptionConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _payment_evidence_response(evidence, order)


@router.get("/payment-evidence", response_model=list[SubscriptionPaymentEvidenceRead])
async def list_payment_evidence(
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=10000),
    order_payload: str | None = Query(default=None, min_length=16, max_length=128),
    order_status: Literal["pending", "expired", "cancelled"] | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
) -> list[SubscriptionPaymentEvidenceRead]:
    _require_admin_access(request)
    evidence = SubscriptionPaymentEvidence
    order = SubscriptionOrder
    statement = (
        select(evidence, order)
        .join(order, order.payload == evidence.order_payload)
        .where(
            (order.status != "paid")
            | order.payment_signature.is_(None)
            | (order.payment_signature != evidence.payment_signature)
        )
    )
    if order_payload is not None:
        statement = statement.where(evidence.order_payload == order_payload)
    if order_status is not None:
        statement = statement.where(order.status == order_status)

    result = await session.execute(
        statement
        .order_by(evidence.observed_at.desc(), evidence.order_payload, evidence.payment_signature)
        .offset(offset)
        .limit(limit)
    )
    return [_payment_evidence_response(row, source_order) for row, source_order in result.all()]
