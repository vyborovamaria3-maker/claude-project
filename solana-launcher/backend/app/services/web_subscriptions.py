"""Standalone website subscription orders. Server-side inputs only.
No RPC, wallet custody, payment signing or transfer here."""

from __future__ import annotations

import os
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal
from urllib.parse import parse_qsl, urlsplit
from uuid import UUID

import base58
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.subscription_settings import SubscriptionSettings
from app.models.user import User
from app.models.web_subscription_order import WebSubscriptionOrder
from app.services.subscription_payment_claims import SignatureConflict, reserve_signature
from app.services.subscriptions import SubscriptionConflictError, _as_utc, _lock_payment_signature

USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
MAX_UNITS = 9_007_199_254_740_991
Currency = Literal["SOL", "USDT"]


@dataclass(frozen=True)
class VerifiedWebPayment:
    signature: str
    reference: str
    recipient: str
    currency: Currency
    total_amount: int
    mint: str | None
    block_time: int
    slot: int


def _currency(c):
    if c not in {"SOL", "USDT"}:
        raise SubscriptionConflictError("Unsupported payment currency")
    return c


def _uuid(value):
    try:
        return str(UUID(str(value)))
    except (ValueError, TypeError):
        raise SubscriptionConflictError("Invalid checkout ID") from None


def _pubkey(value):
    try:
        if len(base58.b58decode(value)) != 32:
            raise ValueError()
    except (ValueError, TypeError):
        raise SubscriptionConflictError("Invalid Solana address") from None


def _decimal_units(amount, currency):
    try:
        units = Decimal(amount) * 10 ** (9 if currency == "SOL" else 6)
        if (
            not units.is_finite()
            or units != units.to_integral_value()
            or not 1 <= units <= MAX_UNITS
        ):
            raise ValueError()
        return int(units)
    except (ValueError, ArithmeticError, TypeError):
        raise SubscriptionConflictError("Invalid payment price") from None


def _validate_url(url, recipient, reference, currency, total_amount):
    try:
        parsed = urlsplit(url)
        pairs = parse_qsl(
            parsed.query, strict_parsing=True, keep_blank_values=True, max_num_fields=6
        )
        q = dict(pairs)
        if (
            len(q) != len(pairs)
            or parsed.scheme != "solana"
            or parsed.netloc
            or parsed.path != recipient
            or parsed.fragment
            or set(q) - {"amount", "reference", "spl-token", "label", "message"}
            or q.get("reference") != reference
            or q.get("spl-token") != (USDT_MINT if currency == "USDT" else None)
            or not re.fullmatch(r"[0-9]{1,16}(?:\.[0-9]{1,9})?", q.get("amount", ""))
            or _decimal_units(q["amount"], currency) != total_amount
        ):
            raise ValueError()
    except (ValueError, KeyError, AttributeError, TypeError):
        raise SubscriptionConflictError("Payment URL does not match order snapshot") from None


async def _price(session, currency, price_policy):
    if price_policy is not None:
        if not (
            os.getenv("ENVIRONMENT") == "test"
            and os.getenv("POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE") == "1"
            and session.get_bind().dialect.name == "sqlite"
        ):
            raise SubscriptionConflictError("Isolated pricing policy unavailable")
        amount, recipient = price_policy(currency)
        return amount, recipient
    row = await session.scalar(
        select(SubscriptionSettings).where(SubscriptionSettings.id == 1).with_for_update()
    )
    if row is None:
        raise SubscriptionConflictError("Subscription pricing unavailable")
    return _decimal_units(
        row.monthly_price_sol if currency == "SOL" else row.monthly_price_usdt, currency
    ), row.solana_recipient_wallet


async def get_web_order(session: AsyncSession, *, owner_id: str, order_id: str):
    return await session.scalar(
        select(WebSubscriptionOrder).where(
            WebSubscriptionOrder.owner_id == _uuid(owner_id),
            WebSubscriptionOrder.id == _uuid(order_id),
        )
    )


async def get_web_order_by_idempotency(
    session: AsyncSession, *, owner_id: str, idempotency_key: str
):
    return await session.scalar(
        select(WebSubscriptionOrder).where(
            WebSubscriptionOrder.owner_id == _uuid(owner_id),
            WebSubscriptionOrder.idempotency_key == _uuid(idempotency_key),
        )
    )


async def create_web_order(
    session: AsyncSession,
    *,
    owner_id: str,
    idempotency_key: str,
    currency: Currency,
    total_amount: int,
    recipient_wallet: str,
    payment_reference: str,
    payment_url: str,
    price_policy: Callable[[Currency], tuple[int, str]] | None = None,
):
    owner_id, idempotency_key, currency = (
        _uuid(owner_id),
        _uuid(idempotency_key),
        _currency(currency),
    )
    try:
        now = datetime.now(UTC)
        # UPDATE expired rows before locking owner. Same lock order as settlement.
        await session.execute(
            update(WebSubscriptionOrder)
            .where(
                WebSubscriptionOrder.owner_id == owner_id,
                WebSubscriptionOrder.status == "pending",
                WebSubscriptionOrder.expires_at <= now,
            )
            .values(status="expired")
            .execution_options(synchronize_session=False)
        )
        owner = await session.scalar(
            select(User)
            .where(User.id == owner_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if owner is None or not owner.is_active:
            raise SubscriptionConflictError("Account is unavailable")
        # Never change an existing quote on retry; validates ownership/idempotency first.
        previous = await session.scalar(
            select(WebSubscriptionOrder)
            .where(
                WebSubscriptionOrder.owner_id == owner_id,
                WebSubscriptionOrder.idempotency_key == idempotency_key,
            )
            .execution_options(populate_existing=True)
        )
        if previous is not None:
            if previous.currency != currency:
                raise SubscriptionConflictError(
                    "Idempotency key already belongs to another currency"
                )
            await session.commit()
            return previous
        pending = await session.scalar(
            select(WebSubscriptionOrder.id).where(
                WebSubscriptionOrder.owner_id == owner_id, WebSubscriptionOrder.status == "pending"
            )
        )
        if pending:
            raise SubscriptionConflictError("Existing checkout is open")
        expected, recipient = await _price(session, currency, price_policy)
        if (
            type(total_amount) is not int
            or not 1 <= total_amount <= MAX_UNITS
            or expected != total_amount
            or recipient != recipient_wallet
        ):
            raise SubscriptionConflictError("Price or recipient changed")
        _pubkey(recipient_wallet)
        _pubkey(payment_reference)
        if payment_reference == recipient_wallet:
            raise SubscriptionConflictError("Reference must be independent of recipient")
        _validate_url(payment_url, recipient_wallet, payment_reference, currency, total_amount)
        order = WebSubscriptionOrder(
            owner_id=owner_id,
            idempotency_key=idempotency_key,
            currency=currency,
            total_amount=total_amount,
            mint=None if currency == "SOL" else USDT_MINT,
            recipient_wallet=recipient_wallet,
            payment_reference=payment_reference,
            payment_url=payment_url,
            access_days=30,
            status="pending",
            created_at=now,
            expires_at=now + timedelta(minutes=30),
        )
        session.add(order)
        await session.commit()
        await session.refresh(order)
        return order
    except (IntegrityError, OperationalError) as exc:
        await session.rollback()
        raise SubscriptionConflictError(
            "Concurrent checkout; retry with original request ID"
        ) from exc
    except Exception:
        await session.rollback()
        raise


def _validate_evidence(order, evidence, now):
    if (
        not isinstance(evidence, VerifiedWebPayment)
        or evidence.reference != order.payment_reference
        or evidence.recipient != order.recipient_wallet
        or evidence.currency != order.currency
        or evidence.mint != order.mint
        or type(evidence.total_amount) is not int
        or evidence.total_amount != order.total_amount
        or type(evidence.block_time) is not int
        or type(evidence.slot) is not int
        or evidence.slot < 0
        or not int(_as_utc(order.created_at).timestamp())
        <= evidence.block_time
        <= int(now.timestamp())
        or not isinstance(evidence.signature, str)
        or not re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]{64,128}", evidence.signature)
    ):
        raise SubscriptionConflictError("Verified payment does not match order")
    try:
        if len(base58.b58decode(evidence.signature)) != 64:
            raise ValueError()
    except ValueError:
        raise SubscriptionConflictError("Invalid payment signature") from None


async def settle_web_order(
    session: AsyncSession, *, owner_id: str, order_id: str, evidence: VerifiedWebPayment
):
    owner_id, order_id = _uuid(owner_id), _uuid(order_id)
    try:
        # Legacy order service locks order -> signature -> user; retain same order.
        order = await session.scalar(
            select(WebSubscriptionOrder)
            .where(WebSubscriptionOrder.id == order_id, WebSubscriptionOrder.owner_id == owner_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if order is None:
            raise LookupError("Order not found")
        now = datetime.now(UTC)
        _validate_evidence(order, evidence, now)
        await _lock_payment_signature(session, evidence.signature)
        # Defensive cross-check old rows in case backfill is incomplete; staged
        # service deployment must still stop older binaries before enabling web.
        if await session.scalar(
            select(SubscriptionOrder.payload).where(
                SubscriptionOrder.payment_signature == evidence.signature
            )
        ) or await session.scalar(
            select(SubscriptionPaymentEvidence.order_payload).where(
                SubscriptionPaymentEvidence.payment_signature == evidence.signature
            )
        ):
            raise SubscriptionConflictError("Payment signature belongs to another checkout")
        await reserve_signature(session, evidence.signature, "web", order_id)
        # SQLite's INSERT is the write lock; re-read state now to ensure competing
        # verifier cannot extend access twice even without row-level FOR UPDATE.
        order = await session.scalar(
            select(WebSubscriptionOrder)
            .where(WebSubscriptionOrder.id == order_id, WebSubscriptionOrder.owner_id == owner_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if order is None:
            raise LookupError("Order not found")
        if order.status in {"paid", "reconciliation_required"}:
            if (
                order.payment_signature != evidence.signature
                or order.block_time != evidence.block_time
                or order.slot != evidence.slot
            ):
                raise SubscriptionConflictError("Order already has different receipt")
            await session.commit()
            return order, _as_utc(order.subscription_expires_at), order.status == "paid"
        if order.status not in {"pending", "expired"}:
            raise SubscriptionConflictError("Order is not payable")
        owner = await session.scalar(
            select(User)
            .where(User.id == owner_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        reconcile = order.status == "expired"
        if not reconcile:
            order_expiry = _as_utc(order.expires_at)
            if order_expiry is None:
                raise SubscriptionConflictError("Order expiry unavailable")
            reconcile = (
                order_expiry <= now or evidence.block_time > int(order_expiry.timestamp())
            )
        if reconcile or owner is None or not owner.is_active:
            order.status = "reconciliation_required"
            expires = None
        else:
            current = _as_utc(owner.subscription_expires_at)
            expires = max(current or now, now) + timedelta(days=order.access_days)
            owner.subscription_expires_at = (
                expires  # never change credentials, profile, wallet or Telegram link
            )
            order.subscription_expires_at = expires
            order.paid_at = now
            order.status = "paid"
        order.payment_signature = evidence.signature
        order.block_time = evidence.block_time
        order.slot = evidence.slot
        await session.commit()
        await session.refresh(order)
        return order, expires, False
    except (IntegrityError, OperationalError, SignatureConflict) as exc:
        await session.rollback()
        raise SubscriptionConflictError("Payment ownership conflict; do not pay again") from exc
    except Exception:
        await session.rollback()
        raise
