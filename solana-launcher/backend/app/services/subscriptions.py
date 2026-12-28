from __future__ import annotations

import base64
import hashlib
from datetime import UTC, datetime, timedelta

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import get_password_hash
from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_order_audit_event import SubscriptionOrderAuditEvent
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.subscription_settings import SubscriptionSettings
from app.models.user import User
from app.schemas.subscription import SubscriptionOrderComplete, SubscriptionOrderCreate
from app.services.subscription_payment_claims import reserve_signature, SignatureConflict


class SubscriptionConflictError(ValueError):
    pass


class SubscriptionPasswordError(RuntimeError):
    pass


async def _lock_payment_signature(session: AsyncSession, signature: str) -> None:
    """Serialize claims for one chain signature across evidence and settlement tables.

    The order-row lock protects retries for one checkout. This transaction-scoped
    advisory lock additionally closes the cross-table race where one transaction
    records evidence while another settles a different order with the same
    signature. Hash collisions only serialize unrelated signatures; they do not
    weaken correctness.
    """
    bind = session.get_bind()
    if bind.dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:signature, 0))"),
            {"signature": signature},
        )


async def _claim_telegram_signature(session: AsyncSession, signature: str, payload: str):
    try:
        await reserve_signature(session, signature, "telegram", payload)
    except SignatureConflict as exc:
        await session.rollback()
        # Keep legacy public error mapping.
        raise SubscriptionConflictError("Solana payment signature is already linked to another order") from exc

def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _fernet(encryption_key: str) -> Fernet:
    digest = hashlib.sha256(encryption_key.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_order_password(password: str, encryption_key: str) -> str:
    return _fernet(encryption_key).encrypt(password.encode("utf-8")).decode("ascii")


def decrypt_order_password(
    ciphertext: str | None,
    encryption_key: str,
    *,
    legacy_encryption_key: str | None = None,
) -> str | None:
    if not ciphertext:
        return None

    keys = [encryption_key]
    if legacy_encryption_key and legacy_encryption_key != encryption_key:
        keys.append(legacy_encryption_key)

    for key in keys:
        try:
            return _fernet(key).decrypt(ciphertext.encode("ascii")).decode("utf-8")
        except (InvalidToken, ValueError):
            continue
    raise SubscriptionPasswordError("Unable to decrypt subscription password")


async def get_subscription_settings(session: AsyncSession) -> SubscriptionSettings:
    settings = await session.get(SubscriptionSettings, 1)
    if settings is not None:
        return settings

    settings = SubscriptionSettings(id=1)
    session.add(settings)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        settings = await session.get(SubscriptionSettings, 1)
        if settings is None:
            raise
        return settings
    await session.refresh(settings)
    return settings


async def _login_owner(session: AsyncSession, login: str) -> User | None:
    result = await session.execute(select(User).where(User.email == login))
    return result.scalar_one_or_none()


async def _existing_demo_order(
    session: AsyncSession,
    telegram_user_id: int,
) -> SubscriptionOrder | None:
    result = await session.execute(
        select(SubscriptionOrder)
        .where(SubscriptionOrder.telegram_user_id == telegram_user_id)
        .where(SubscriptionOrder.currency == "DEMO")
        .where(SubscriptionOrder.status.in_(("pending", "paid")))
        .limit(1)
    )
    return result.scalar_one_or_none()


def _validate_order_shape(payload: SubscriptionOrderCreate) -> None:
    if payload.currency == "DEMO":
        if payload.total_amount != 0:
            raise SubscriptionConflictError("Demo order must be free")
        if payload.recipient_wallet or payload.payment_reference or payload.payment_url:
            raise SubscriptionConflictError("Demo order cannot contain payment details")
        return

    if payload.total_amount <= 0:
        raise SubscriptionConflictError("Paid subscription amount must be greater than zero")
    if not payload.recipient_wallet or not payload.payment_reference or not payload.payment_url:
        raise SubscriptionConflictError("Solana payment details are required")


async def _expire_pending_orders(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    payload: str | None = None,
) -> int:
    """Mark overdue pending orders as expired using a conditional database update."""
    current = now or datetime.now(UTC)
    statement = (
        update(SubscriptionOrder)
        .where(
            SubscriptionOrder.status == "pending",
            SubscriptionOrder.expires_at <= current,
        )
        .values(status="expired", updated_at=current)
    )
    if payload is not None:
        statement = statement.where(SubscriptionOrder.payload == payload)
    result = await session.execute(statement.returning(SubscriptionOrder.payload))
    return len(result.scalars().all())


async def create_subscription_order(
    session: AsyncSession,
    payload: SubscriptionOrderCreate,
) -> SubscriptionOrder:
    _validate_order_shape(payload)
    await _expire_pending_orders(session)

    # Disabled accounts must not reuse checkout payloads or reserve new orders.
    login_owner = await _login_owner(session, payload.login)
    if login_owner is not None and not login_owner.is_active:
        raise SubscriptionConflictError("This account is disabled")
    if login_owner is not None and login_owner.telegram_id != str(payload.telegram_user_id):
        raise SubscriptionConflictError("This login is already in use")

    # Lock checkout rows before the account row. Completion uses the same
    # order -> user lock order; taking the user lock first here can deadlock
    # against a concurrent payment completion.
    existing_result = await session.execute(
        select(SubscriptionOrder)
        .where(SubscriptionOrder.payload == payload.payload)
        .with_for_update()
    )
    existing = existing_result.scalar_one_or_none()
    if existing is not None:
        same_order = (
            existing.telegram_user_id == payload.telegram_user_id
            and existing.login == payload.login
            and existing.currency == payload.currency
            and existing.total_amount == payload.total_amount
            and existing.access_days == payload.access_days
            and existing.recipient_wallet == payload.recipient_wallet
        )
        if not same_order:
            raise SubscriptionConflictError("Subscription payload already belongs to another order")
        if existing.status in {"expired", "cancelled"}:
            raise SubscriptionConflictError(
                "Subscription order is no longer active; create a new checkout"
            )
        telegram_owner_result = await session.execute(
            select(User)
            .where(User.telegram_id == str(payload.telegram_user_id))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        telegram_owner = telegram_owner_result.scalar_one_or_none()
        if telegram_owner is not None and not telegram_owner.is_active:
            raise SubscriptionConflictError("This account is disabled")
        return existing

    # Acquire any existing checkout row lock before locking its owner. This
    # matches complete_subscription_order's order -> user lock sequence.
    pending_result = await session.execute(
        select(SubscriptionOrder)
        .where(SubscriptionOrder.login == payload.login)
        .where(SubscriptionOrder.status == "pending")
        .order_by(SubscriptionOrder.payload)
        .with_for_update()
        .limit(1)
    )
    pending_order = pending_result.scalar_one_or_none()

    telegram_owner_result = await session.execute(
        select(User)
        .where(User.telegram_id == str(payload.telegram_user_id))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    telegram_owner = telegram_owner_result.scalar_one_or_none()
    if telegram_owner is not None and not telegram_owner.is_active:
        raise SubscriptionConflictError("This account is disabled")

    # Re-read after the account lock: a concurrent creator for the same
    # Telegram user may have committed while this request waited for it.
    pending_result = await session.execute(
        select(SubscriptionOrder)
        .where(SubscriptionOrder.login == payload.login)
        .where(SubscriptionOrder.status == "pending")
        .order_by(SubscriptionOrder.payload)
        .with_for_update()
        .limit(1)
    )
    pending_order = pending_result.scalar_one_or_none()

    if payload.currency == "DEMO":
        demo_order = await _existing_demo_order(session, payload.telegram_user_id)
        if demo_order is not None:
            if demo_order.status == "pending" and demo_order.login == payload.login:
                return demo_order
            raise SubscriptionConflictError("Free demo access has already been used")
    if pending_order is not None:
        if pending_order.telegram_user_id != payload.telegram_user_id:
            raise SubscriptionConflictError("This login is reserved by another pending order")
        same_checkout = (
            pending_order.currency == payload.currency
            and pending_order.total_amount == payload.total_amount
            and pending_order.access_days == payload.access_days
            and pending_order.recipient_wallet == payload.recipient_wallet
        )
        if same_checkout:
            return pending_order
        # Do not overwrite a checkout that completed after the initial read.
        # Cancellation and insertion of its replacement commit together.
        cancelled = await session.execute(
            update(SubscriptionOrder)
            .where(
                SubscriptionOrder.payload == pending_order.payload,
                SubscriptionOrder.status == "pending",
            )
            .values(status="cancelled", updated_at=datetime.now(UTC))
            .returning(SubscriptionOrder.payload)
        )
        if cancelled.scalar_one_or_none() is None:
            await session.rollback()
            raise SubscriptionConflictError("Checkout changed; reload before creating another")

    order = SubscriptionOrder(
        payload=payload.payload,
        telegram_user_id=payload.telegram_user_id,
        username=payload.username,
        login=payload.login,
        currency=payload.currency,
        total_amount=payload.total_amount,
        access_days=payload.access_days,
        recipient_wallet=payload.recipient_wallet,
        payment_reference=payload.payment_reference,
        payment_url=payload.payment_url,
        status="pending",
    )
    session.add(order)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise SubscriptionConflictError("Subscription order conflicts with existing data") from exc
    await session.refresh(order)
    return order


async def get_subscription_order(session: AsyncSession, payload: str) -> SubscriptionOrder | None:
    await _expire_pending_orders(session, payload=payload)
    await session.commit()
    return await session.get(SubscriptionOrder, payload)


async def record_subscription_payment_evidence(
    session: AsyncSession,
    payload: str,
    payment_signature: str,
    *,
    block_time: int | None = None,
    slot: int | None = None,
) -> tuple[SubscriptionPaymentEvidence, SubscriptionOrder]:
    """Persist trusted on-chain evidence once without granting subscription access."""
    order_result = await session.execute(
        select(SubscriptionOrder)
        .where(SubscriptionOrder.payload == payload)
        .with_for_update()
    )
    order = order_result.scalar_one_or_none()
    if order is None:
        raise LookupError("Subscription order not found")
    if order.currency not in {"SOL", "USDT"}:
        raise SubscriptionConflictError("Order does not require payment")
    if (block_time is None) != (slot is None):
        raise SubscriptionConflictError("Verified block time and slot must be supplied together")
    if block_time is not None and (block_time < 0 or slot is None or slot < 0):
        raise SubscriptionConflictError("Verified Solana chain position is invalid")
    if order.status == "paid" and order.payment_signature != payment_signature:
        raise SubscriptionConflictError(
            "Paid order cannot accept evidence for a different payment signature"
        )

    await _lock_payment_signature(session, payment_signature)
    conflicting_order = await session.scalar(
        select(SubscriptionOrder.payload)
        .where(SubscriptionOrder.payment_signature == payment_signature)
        .where(SubscriptionOrder.payload != payload)
        .limit(1)
    )
    if conflicting_order is not None:
        raise SubscriptionConflictError(
            "Solana payment signature is already settled for another order"
        )

    conflicting_evidence = await session.scalar(
        select(SubscriptionPaymentEvidence.order_payload)
        .where(SubscriptionPaymentEvidence.payment_signature == payment_signature)
        .where(SubscriptionPaymentEvidence.order_payload != payload)
        .limit(1)
    )
    if conflicting_evidence is not None:
        raise SubscriptionConflictError(
            "Solana payment signature is already recorded for another order"
        )

    await _claim_telegram_signature(session, payment_signature, payload)
    identity = (payload, payment_signature)
    evidence = await session.get(SubscriptionPaymentEvidence, identity)
    if evidence is None:
        evidence = SubscriptionPaymentEvidence(
            order_payload=payload,
            payment_signature=payment_signature,
            block_time=block_time,
            slot=slot,
        )
        session.add(evidence)
        try:
            await session.commit()
        except IntegrityError as exc:
            # A concurrent verifier may have inserted the same evidence after
            # our initial read. Re-read only after rolling back the failed
            # transaction so the idempotent request returns the canonical row.
            await session.rollback()
            evidence = await session.get(SubscriptionPaymentEvidence, identity)
            if evidence is None:
                conflicting_evidence = await session.scalar(
                    select(SubscriptionPaymentEvidence.order_payload)
                    .where(SubscriptionPaymentEvidence.payment_signature == payment_signature)
                    .where(SubscriptionPaymentEvidence.order_payload != payload)
                    .limit(1)
                )
                if conflicting_evidence is not None:
                    raise SubscriptionConflictError(
                        "Solana payment signature is already recorded for another order"
                    ) from exc
                raise
        await session.refresh(evidence)

    # Keep the first trusted chain position immutable. A legacy evidence row
    # without metadata can be enriched by a later finalized verifier response.
    if evidence.block_time is not None and block_time is not None:
        if evidence.block_time != block_time or evidence.slot != slot:
            raise SubscriptionConflictError(
                "Payment evidence already has a different finalized chain position"
            )
    elif block_time is not None:
        evidence.block_time = block_time
        evidence.slot = slot
        await session.commit()
        await session.refresh(evidence)

    await session.refresh(order)
    return evidence, order


async def complete_subscription_order(
    session: AsyncSession,
    payload: str,
    completion: SubscriptionOrderComplete,
    *,
    encryption_key: str,
    legacy_encryption_key: str | None = None,
    allow_expired_verified_evidence: bool = False,
) -> tuple[SubscriptionOrder, str, datetime, bool]:
    result = await session.execute(
        select(SubscriptionOrder).where(SubscriptionOrder.payload == payload).with_for_update()
    )
    order = result.scalar_one_or_none()
    if order is None:
        raise LookupError("Subscription order not found")

    if order.status == "paid":
        if completion.payment_signature != order.payment_signature:
            raise SubscriptionConflictError(
                "Subscription order was already completed with a different payment signature"
            )
        user_result = await session.execute(
            select(User)
            .where(User.telegram_id == str(order.telegram_user_id))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        user = user_result.scalar_one_or_none()
        if user is None or not user.is_active:
            raise SubscriptionConflictError(
                "Paid subscription belongs to a disabled or missing account"
            )
        password = decrypt_order_password(
            order.password_ciphertext,
            encryption_key,
            legacy_encryption_key=legacy_encryption_key,
        )
        if not password:
            raise SubscriptionPasswordError("Paid subscription has no recoverable password")
        expires_at = _as_utc(user.subscription_expires_at)
        if expires_at is None:
            raise SubscriptionPasswordError("Paid subscription has no active entitlement")
        return order, password, expires_at, True

    if allow_expired_verified_evidence and order.status != "expired":
        raise SubscriptionConflictError("Only expired checkouts can use payment recovery")
    recovering_expired_order = (
        allow_expired_verified_evidence and order.status == "expired"
    )
    if order.status != "pending" and not recovering_expired_order:
        raise SubscriptionConflictError("Subscription order is not payable")

    now = datetime.now(UTC)
    order_expires_at = _as_utc(order.expires_at)
    evidence: SubscriptionPaymentEvidence | None = None
    if recovering_expired_order:
        if order.currency not in {"SOL", "USDT"} or not completion.payment_signature:
            raise SubscriptionConflictError(
                "Only verified SOL or USDT payments can recover an expired checkout"
            )
        if order_expires_at is None:
            raise SubscriptionConflictError("Expired checkout has no valid expiry timestamp")
        if order_expires_at > now:
            raise SubscriptionConflictError("Checkout has not reached its expiry timestamp")
        await _lock_payment_signature(session, completion.payment_signature)
        evidence = await session.scalar(
            select(SubscriptionPaymentEvidence)
            .where(
                SubscriptionPaymentEvidence.order_payload == payload,
                SubscriptionPaymentEvidence.payment_signature == completion.payment_signature,
            )
            .with_for_update()
        )
        if evidence is None or evidence.block_time is None or evidence.slot is None:
            raise SubscriptionConflictError(
                "Recovery requires matching finalized payment evidence with chain position"
            )
        if evidence.block_time > int(order_expires_at.timestamp()):
            raise SubscriptionConflictError(
                "Payment was confirmed after checkout expiry and cannot be auto-recovered"
            )
    elif order_expires_at is None or order_expires_at <= now:
        order.status = "expired"
        order.updated_at = now
        await session.commit()
        raise SubscriptionConflictError("Subscription order has expired")

    if order.currency == "DEMO":
        if completion.payment_signature:
            raise SubscriptionConflictError("Demo activation cannot contain a payment signature")
    elif not completion.payment_signature:
        raise SubscriptionConflictError("Verified Solana payment signature is required")

    if completion.payment_signature:
        await _lock_payment_signature(session, completion.payment_signature)
        signature_result = await session.execute(
            select(SubscriptionOrder.payload)
            .where(SubscriptionOrder.payment_signature == completion.payment_signature)
            .where(SubscriptionOrder.payload != payload)
            .limit(1)
        )
        if signature_result.scalar_one_or_none() is not None:
            raise SubscriptionConflictError(
                "Solana payment signature is already linked to another order"
            )

        evidence_result = await session.execute(
            select(SubscriptionPaymentEvidence.order_payload)
            .where(
                SubscriptionPaymentEvidence.payment_signature
                == completion.payment_signature
            )
            .where(SubscriptionPaymentEvidence.order_payload != payload)
            .limit(1)
        )
        if evidence_result.scalar_one_or_none() is not None:
            raise SubscriptionConflictError(
                "Solana payment signature is already recorded as evidence for another order"
            )

    if completion.payment_signature:
        await _claim_telegram_signature(session, completion.payment_signature, payload)

    login_owner = await _login_owner(session, order.login)
    if login_owner is not None and not login_owner.is_active:
        raise SubscriptionConflictError("This account is disabled")
    if login_owner is not None and login_owner.telegram_id != str(order.telegram_user_id):
        raise SubscriptionConflictError("This login is already in use")

    user_result = await session.execute(
        select(User)
        .where(User.telegram_id == str(order.telegram_user_id))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    user = user_result.scalar_one_or_none()

    if user is None:
        user = User(
            telegram_id=str(order.telegram_user_id),
            telegram_username=order.username,
            email=order.login,
            is_active=True,
        )
        session.add(user)
        current_expiry = None
    else:
        if not user.is_active:
            raise SubscriptionConflictError("This account is disabled")
        current_expiry = _as_utc(user.subscription_expires_at)
        user.telegram_username = order.username
        user.email = order.login

    base_expiry = current_expiry if current_expiry and current_expiry > now else now
    expires_at = base_expiry + timedelta(days=order.access_days)
    user.hashed_password = get_password_hash(completion.password)
    user.subscription_expires_at = expires_at

    order.status = "paid"
    order.password_ciphertext = encrypt_order_password(completion.password, encryption_key)
    order.payment_signature = completion.payment_signature
    order.paid_at = now

    if recovering_expired_order:
        assert evidence is not None  # Verified above with a finalized chain position.
        session.add(
            SubscriptionOrderAuditEvent(
                order_payload=order.payload,
                event_type="admin_recovery_settled",
                actor="subscription_admin_api_key",
                payment_signature=completion.payment_signature,
                block_time=evidence.block_time,
                slot=evidence.slot,
            )
        )

    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise SubscriptionConflictError(
            "Subscription payment conflicts with existing data"
        ) from exc
    await session.refresh(order)
    return order, completion.password, expires_at, False
