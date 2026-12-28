(
    "Disabled-by-default web-only checkout. "
    "All payment proofs originate on a private read-only verifier."
)

from __future__ import annotations

import asyncio
import json
import os
import secrets
from datetime import UTC, datetime
from decimal import Decimal
from typing import Literal
from urllib.parse import urlencode, urlsplit
from uuid import UUID

import base58
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.web_subscription_renewal_auth import get_checkout_user
from app.api.v1.web_subscription_renewal_auth import router as renewal_login_router
from app.core.rate_limit import RateLimiterUnavailable
from app.db.session import get_db
from app.models.subscription_settings import SubscriptionSettings
from app.models.user import User
from app.models.web_subscription_order import WebSubscriptionOrder
from app.services.subscriptions import SubscriptionConflictError
from app.services.web_subscriptions import (
    VerifiedWebPayment,
    create_web_order,
    get_web_order,
    get_web_order_by_idempotency,
    settle_web_order,
)

router = APIRouter()
router.include_router(renewal_login_router)
USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
MAX_UNITS = (1 << 53) - 1
Currency = Literal["SOL", "USDT"]


class NewOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    currency: Currency
    idempotency_key: UUID


def _utc(value):
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _error(code, detail):
    return HTTPException(status_code=code, detail=detail)


def _mode(req: Request) -> str:
    if os.getenv("POTAPOFF_WEB_SUBSCRIPTION_ENABLED") != "1":
        raise _error(404, "Checkout not enabled")
    if os.getenv("POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE") == "1":
        settings = req.app.state.settings
        if (
            os.getenv("POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED") == "1"
            or settings.environment.strip().lower() != "test"
            or os.getenv("ENVIRONMENT") != "test"
            or os.getenv("POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE") != "1"
            or not settings.database_url.startswith("sqlite")
            or not callable(getattr(req.app.state, "web_subscription_test_price_policy", None))
            or not callable(getattr(req.app.state, "web_subscription_test_verifier", None))
        ):
            raise _error(503, "Checkout test isolation not configured")
        return "test"
    if os.getenv("POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED") != "1":
        raise _error(503, "Payment network not enabled")
    _verifier_config(req)
    return "mainnet"


def _origin_guard(req: Request):
    origin = os.getenv("POTAPOFF_WEB_SUBSCRIPTION_ORIGIN", "").strip()
    try:
        parts = urlsplit(origin)
        valid = (
            parts.scheme == "https"
            and parts.hostname
            and not (
                parts.path or parts.username or parts.password or parts.query or parts.fragment
            )
        )
    except ValueError:
        valid = False
    if not valid:
        raise _error(503, "Web checkout origin not configured")
    if req.headers.get("origin") != origin or req.headers.get("sec-fetch-site") != "same-origin":
        raise _error(403, "Same-origin website required")


async def _limit(req, user, action, mode, limit, window):
    try:
        # Require the shared limiter on every real-money path. In isolated
        # fixture apps the ordinary in-memory RateLimiter is sufficient.
        result = await req.app.state.rate_limiter.allow(
            f"web-subscription:{action}:{user.id}",
            limit=limit,
            window_seconds=window,
            require_shared=(mode == "mainnet"),
        )
        if not result.allowed:
            raise HTTPException(
                429, "Too many checkout requests", headers={"Retry-After": str(result.retry_after)}
            )
        if mode == "mainnet" and action == "verify":
            # Shared service-level quota as well as account quota; prevents
            # multiple accounts from causing an unbounded verifier RPC queue.
            overall = await req.app.state.rate_limiter.allow(
                "web-subscription:verify:global", limit=30, window_seconds=60, require_shared=True
            )
            if not overall.allowed:
                raise HTTPException(
                    429, "Payment verifier busy", headers={"Retry-After": str(overall.retry_after)}
                )
    except RateLimiterUnavailable as exc:
        raise _error(503, "Checkout temporarily unavailable") from exc


def _response_headers(res: Response):
    res.headers["Cache-Control"] = "no-store, private"
    res.headers["Pragma"] = "no-cache"


def _price_units(value: Decimal, currency: Currency) -> int:
    amount = Decimal(value)
    if not amount.is_finite() or amount < 0:
        raise _error(503, "Tariff invalid")
    units = amount * (10 ** (9 if currency == "SOL" else 6))
    if units != units.to_integral_value() or units > MAX_UNITS:
        raise _error(503, "Tariff invalid")
    return int(units)


def _display(units, currency):
    scale = 9 if currency == "SOL" else 6
    whole, frac = divmod(units, 10**scale)
    suffix = f"{frac:0{scale}d}".rstrip("0")
    return f"{whole}.{suffix}" if suffix else str(whole)


def _wallet(value):
    try:
        raw = base58.b58decode(value)
        if len(raw) != 32 or base58.b58encode(raw).decode() != value:
            raise ValueError()
        # Do not advertise a burn/system address as a merchant wallet.
        if not any(raw):
            raise ValueError()
        return value
    except (ValueError, TypeError):
        raise _error(503, "Payment recipient not configured") from None


def _payment_url(recipient, reference, currency, units):
    params = {
        "amount": _display(units, currency),
        "reference": reference,
        "label": "POTAPoff",
        "message": "30-day website subscription",
    }
    if currency == "USDT":
        params["spl-token"] = USDT_MINT
    return f"solana:{recipient}?{urlencode(params)}"


async def _settings(req, session, mode):
    # This GET never provisions a row or changes prices.
    return await session.get(SubscriptionSettings, 1)


def _serialize(order, mode, *, expiry=None, paid=False):
    live = mode == "mainnet"
    effective_status = order.status
    if effective_status == "pending" and _utc(order.expires_at) <= datetime.now(UTC):
        effective_status = "expired"
    return {
        "id": str(order.id),
        "network": "solana",
        "live_payments_enabled": live,
        "currency": order.currency,
        "mint": getattr(order, "mint", None),
        "total_amount": str(order.total_amount),
        "amount": _display(order.total_amount, order.currency),
        "access_days": order.access_days,
        "recipient_wallet": order.recipient_wallet if live else None,
        "payment_reference": order.payment_reference if live else None,
        "payment_url": order.payment_url
        if live and order.status == "pending" and _utc(order.expires_at) > datetime.now(UTC)
        else None,
        "status": effective_status,
        "created_at": _utc(order.created_at),
        "expires_at": _utc(order.expires_at),
        "subscription_expires_at": _utc(expiry or getattr(order, "subscription_expires_at", None)),
        "already_paid": paid,
    }


def _verifier_config(req):
    endpoint = os.getenv("POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_URL", "").strip()
    key = os.getenv("POTAPOFF_WEB_SUBSCRIPTION_VERIFIER_KEY", "")
    keys = [
        getattr(req.app.state.settings, x, "")
        for x in (
            "subscription_internal_key",
            "subscription_admin_key",
            "backend_api_key",
            "secret_key",
        )
    ]
    try:
        u = urlsplit(endpoint)
        valid = (
            u.scheme in ("http", "https")
            and bool(u.hostname)
            and u.path == "/api/internal/web-subscription-verify"
            and not (u.username or u.password or u.query or u.fragment)
        )
        # Private network deployment must supply the actual internal URL. The
        # key is dedicated and never shared with existing order/admin endpoints.
        if not valid or len(key) < 32 or key != key.strip() or key in keys:
            raise ValueError()
    except ValueError:
        raise _error(503, "Payment verifier not configured") from None
    return endpoint, key


async def _verify(req, mode, snapshot):
    if mode == "test":
        # No mock RPC mode in deployed Node. Fixtures inject a callable only in
        # the isolated app/SQLite process before requests are accepted.
        return await req.app.state.web_subscription_test_verifier(snapshot)
    endpoint, key = _verifier_config(req)
    try:
        async with (
            asyncio.timeout(18),
            httpx.AsyncClient(
                timeout=httpx.Timeout(16.0, connect=3.0),
                follow_redirects=False,
                trust_env=False,
            ) as client,
        ):
            response = await client.post(
                endpoint, json=snapshot, headers={"X-Web-Subscription-Verifier-Key": key}
            )
            response.raise_for_status()
            if len(response.content) > 4096:
                raise ValueError()
            proof = response.json()
            if proof == {"status": "pending"}:
                return None
            if (
                not isinstance(proof, dict)
                or set(proof) != {"status", "signature", "block_time", "slot"}
                or proof["status"] != "verified"
                or type(proof["signature"]) is not str
                or type(proof["block_time"]) is not int
                or type(proof["slot"]) is not int
                or proof["slot"] < 0
                or proof["block_time"] <= 0
            ):
                raise ValueError()
        return VerifiedWebPayment(
            signature=proof["signature"],
            reference=snapshot["reference"],
            recipient=snapshot["recipient"],
            currency=snapshot["currency"],
            total_amount=snapshot["total_amount"],
            mint=USDT_MINT if snapshot["currency"] == "USDT" else None,
            block_time=proof["block_time"],
            slot=proof["slot"],
        )
    except (ValueError, httpx.HTTPError, TimeoutError):
        # Do not turn an outage or truncated scan into a failed payment.
        raise _error(503, "Payment verification temporarily unavailable") from None


@router.get("/settings")
async def read_settings(
    req: Request,
    response: Response,
    user: User = Depends(get_checkout_user),
    session: AsyncSession = Depends(get_db),
):
    mode = _mode(req)
    _response_headers(response)
    await _limit(req, user, "settings", mode, 20, 60)
    methods = []
    if mode == "test":
        policy = req.app.state.web_subscription_test_price_policy
        try:
            sol, sol_wallet = policy("SOL")
            usdt, usdt_wallet = policy("USDT")
        except Exception:
            raise _error(503, "Test tariff storage unavailable") from None
        for c, n, w in [("SOL", sol, sol_wallet), ("USDT", usdt, usdt_wallet)]:
            if type(n) is not int or not 0 <= n <= MAX_UNITS:
                raise _error(503, "Test tariff invalid")
            if n > 0:
                _wallet(w)
                methods.append(c)
    else:
        p = await _settings(req, session, mode)
        sol = _price_units(p.monthly_price_sol if p else Decimal(0), "SOL")
        usdt = _price_units(p.monthly_price_usdt if p else Decimal(0), "USDT")
        if p and p.solana_recipient_wallet and not p.free_demo_enabled:
            _wallet(p.solana_recipient_wallet)
            methods = [c for c, n in [("SOL", sol), ("USDT", usdt)] if n > 0]
    # Recover the one still-payable order after logout, storage loss or a new
    # device. The owner comes solely from the authenticated backend identity.
    current_id = await session.scalar(
        select(WebSubscriptionOrder.id).where(
            WebSubscriptionOrder.owner_id == str(user.id),
            WebSubscriptionOrder.status == "pending",
            WebSubscriptionOrder.expires_at > datetime.now(UTC),
        )
    )
    return {
        "network": "solana",
        "live_payments_enabled": mode == "mainnet",
        "monthly_price_sol": _display(sol, "SOL"),
        "monthly_price_usdt": _display(usdt, "USDT"),
        "pending_order_id": str(current_id) if current_id else None,
        "methods": methods,
    }


@router.post("/orders")
async def new_order(
    body: NewOrder,
    req: Request,
    response: Response,
    user: User = Depends(get_checkout_user),
    session: AsyncSession = Depends(get_db),
):
    mode = _mode(req)
    _origin_guard(req)
    _response_headers(response)
    await _limit(req, user, "create", mode, 5, 60)
    owner = str(user.id)
    old = await get_web_order_by_idempotency(
        session, owner_id=owner, idempotency_key=str(body.idempotency_key)
    )
    if old is not None:
        if old.currency != body.currency:
            raise _error(409, "Order currency already fixed")
        return _serialize(old, mode)
    if mode == "test":
        try:
            units, recipient = req.app.state.web_subscription_test_price_policy(body.currency)
        except Exception:
            raise _error(503, "Test tariff storage unavailable") from None
        if type(units) is not int or not 0 <= units <= MAX_UNITS:
            raise _error(503, "Test tariff invalid")
    else:
        p = await _settings(req, session, mode)
        if not p or p.free_demo_enabled:
            raise _error(409, "Paid checkout unavailable")
        units = _price_units(
            p.monthly_price_sol if body.currency == "SOL" else p.monthly_price_usdt, body.currency
        )
        recipient = p.solana_recipient_wallet
    if units == 0:
        raise _error(409, "Tariff disabled")
    recipient = _wallet(recipient)
    reference = base58.b58encode(secrets.token_bytes(32)).decode()
    url = _payment_url(recipient, reference, body.currency, units)
    options = (
        {"price_policy": req.app.state.web_subscription_test_price_policy} if mode == "test" else {}
    )
    try:
        order = await create_web_order(
            session,
            owner_id=owner,
            idempotency_key=str(body.idempotency_key),
            currency=body.currency,
            total_amount=units,
            recipient_wallet=recipient,
            payment_reference=reference,
            payment_url=url,
            **options,
        )
    except SubscriptionConflictError as exc:
        raise _error(409, str(exc)) from None
    return _serialize(order, mode)


@router.get("/orders/{order_id}")
async def read_order(
    order_id: UUID,
    req: Request,
    response: Response,
    user: User = Depends(get_checkout_user),
    session: AsyncSession = Depends(get_db),
):
    mode = _mode(req)
    _response_headers(response)
    await _limit(req, user, "status", mode, 30, 60)
    order = await get_web_order(session, owner_id=str(user.id), order_id=str(order_id))
    if order is None:
        raise _error(404, "Order not found")
    return _serialize(order, mode)


@router.post("/orders/{order_id}/verify")
async def verify_order(
    order_id: UUID,
    req: Request,
    response: Response,
    user: User = Depends(get_checkout_user),
    session: AsyncSession = Depends(get_db),
):
    mode = _mode(req)
    _origin_guard(req)
    _response_headers(response)
    # The request carries no proof, amount, reference, recipient or owner.
    # Restrict the body as well; do not silently accept forged fields.
    body = b""
    async for chunk in req.stream():
        if len(body) + len(chunk) > 16:
            raise _error(422, "Verification request body must be empty")
        body += chunk
    if body:
        if req.headers.get("content-type", "").split(";", 1)[0].lower() != "application/json":
            raise _error(422, "Verification request body must be empty")
        try:
            if json.loads(body) != {}:
                raise ValueError()
        except (ValueError, TypeError):
            raise _error(422, "Verification request body must be empty") from None
    await _limit(req, user, "verify", mode, 5, 60)
    owner = str(user.id)
    order = await get_web_order(session, owner_id=owner, order_id=str(order_id))
    if order is None:
        raise _error(404, "Order not found")
    if order.status in {"paid", "reconciliation_required"}:
        return _serialize(order, mode, paid=order.status == "paid")
    captured = _serialize(order, mode)
    snapshot = {
        "reference": order.payment_reference,
        "recipient": order.recipient_wallet,
        "currency": order.currency,
        "total_amount": order.total_amount,
        "created_at": _utc(order.created_at).isoformat(),
    }
    # Free the read transaction and row locks before waiting for a network
    # result, then let settlement re-lock and recheck ownership and exposure.
    await session.rollback()
    evidence = await _verify(req, mode, snapshot)
    if evidence is None:
        return captured
    try:
        order, expiry, already = await settle_web_order(
            session, owner_id=owner, order_id=str(order_id), evidence=evidence
        )
        return _serialize(order, mode, expiry=expiry, paid=already)
    except LookupError:
        raise _error(404, "Order not found") from None
    except SubscriptionConflictError as exc:
        raise _error(409, str(exc)) from None
