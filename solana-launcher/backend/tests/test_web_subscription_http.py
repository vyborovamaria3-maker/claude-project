"""Offline canonical ASGI acceptance. Real auth/session & DB; no production DB or network."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import base58
import jwt
import pytest
from app.api.v1.web_subscriptions import USDT_MINT
from app.models.user import User
from app.models.web_subscription_order import WebSubscriptionOrder
from app.services.web_subscriptions import VerifiedWebPayment

PATH = "/api/v1/web-subscriptions"
ORIGIN = "https://localhost:28443"
H = {"origin": ORIGIN, "sec-fetch-site": "same-origin"}
RECIPIENT = base58.b58encode(bytes([15]) * 32).decode()


async def setup(test_app, monkeypatch):
    for k, v in {
        "ENVIRONMENT": "test",
        "POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE": "1",
        "POTAPOFF_WEB_SUBSCRIPTION_ENABLED": "1",
        "POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE": "1",
        "POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED": "0",
        "POTAPOFF_WEB_SUBSCRIPTION_ORIGIN": ORIGIN,
    }.items():
        monkeypatch.setenv(k, v)
    ids = [str(uuid4()), str(uuid4())]
    async with test_app.state.sessionmaker() as s:
        for i, k in enumerate(ids):
            s.add(
                User(
                    id=k,
                    email=f"fixture-{i}@test.invalid",
                    hashed_password=f"fixture-hash-{i}",
                    is_active=True,
                    subscription_expires_at=datetime.now(UTC) - timedelta(days=2),
                )
            )
        await s.commit()
    pricing = {"SOL": 100000001, "USDT": 12345678}
    state = {"proof": None, "calls": 0}

    def policy(c):
        return pricing[c], RECIPIENT

    async def verifier(snapshot):
        state["calls"] += 1
        marker = state["proof"]
        if marker is None:
            return None
        return VerifiedWebPayment(
            signature=marker,
            reference=snapshot["reference"],
            recipient=snapshot["recipient"],
            currency=snapshot["currency"],
            total_amount=snapshot["total_amount"],
            mint=USDT_MINT if snapshot["currency"] == "USDT" else None,
            block_time=int(datetime.now(UTC).timestamp()),
            slot=999,
        )

    test_app.state.web_subscription_test_price_policy = policy
    test_app.state.web_subscription_test_verifier = verifier
    tokens = [
        jwt.encode(
            {"sub": k, "exp": datetime.now(UTC) + timedelta(minutes=30)},
            test_app.state.settings.secret_key,
            algorithm=test_app.state.settings.algorithm,
        )
        for k in ids
    ]
    return ids, pricing, state, [{**H, "Authorization": "Bearer " + x} for x in tokens]


@pytest.mark.asyncio
async def test_real_session_two_currencies_and_idempotency(test_app, client, monkeypatch):
    ids, prices, verifier, headers = await setup(test_app, monkeypatch)
    prices_before = dict(prices)
    for i, currency in enumerate(("SOL", "USDT")):
        h = headers[i]
        r = await client.get(PATH + "/settings", headers=h)
        assert r.status_code == 200, r.text
        assert (
            set(r.json()["methods"]) == {"SOL", "USDT"}
            if i == 0
            else set(r.json()["methods"]) == {"USDT"}
        )
        assert r.json()["live_payments_enabled"] is False
        key = str(uuid4())
        body = {"currency": currency, "idempotency_key": key}
        r = await client.post(PATH + "/orders", headers=h, json=body)
        assert r.status_code == 200, r.text
        order = r.json()
        assert (
            order["total_amount"] == str(prices_before[currency]) and order["currency"] == currency
        )
        assert order["payment_url"] is None and order["recipient_wallet"] is None
        assert order["mint"] == (USDT_MINT if currency == "USDT" else None)
        assert order["live_payments_enabled"] is False and order["status"] == "pending"
        prices[currency] = 0
        recovered = await client.get(PATH + "/settings", headers=h)
        assert recovered.json()["pending_order_id"] == order["id"]
        assert (await client.get(PATH + "/settings", headers=headers[1 - i])).json()[
            "pending_order_id"
        ] is None
        r = await client.post(PATH + "/orders", headers=h, json=body)
        assert r.status_code == 200 and r.json()["id"] == order["id"]
        url = PATH + "/orders/" + order["id"]
        assert (await client.get(url, headers=headers[1 - i])).status_code == 404
        assert (
            await client.post(url + "/verify", headers=headers[1 - i], json={})
        ).status_code == 404
        verifier["proof"] = None
        assert (await client.post(url + "/verify", headers=h, json={})).json()[
            "status"
        ] == "pending"
        verifier["proof"] = base58.b58encode(bytes([40 + i]) * 64).decode()
        paid = await client.post(url + "/verify", headers=h)
        assert paid.status_code == 200, paid.text
        result = paid.json()
        assert result["status"] == "paid" and result["subscription_expires_at"] is not None
        repeat = await client.post(url + "/verify", headers=h, json={})
        assert (
            repeat.status_code == 200
            and repeat.json()["subscription_expires_at"] == result["subscription_expires_at"]
        )
        async with test_app.state.sessionmaker() as s:
            user = await s.get(User, ids[i])
            assert user.hashed_password == f"fixture-hash-{i}"
            assert user.email == f"fixture-{i}@test.invalid"
            assert user.subscription_expires_at is not None
            assert user.subscription_expires_at.replace(tzinfo=UTC) > datetime.now(UTC) + timedelta(
                days=29
            )


@pytest.mark.asyncio
async def test_feature_flags_auth_origin_and_no_browser_proof(test_app, client, monkeypatch):
    _, _, verifier, headers = await setup(test_app, monkeypatch)
    h = headers[0]
    body = {"currency": "SOL", "idempotency_key": str(uuid4())}
    assert (await client.get(PATH + "/settings")).status_code == 401
    assert (
        await client.post(
            PATH + "/orders", headers={**h, "origin": "https://other.invalid"}, json=body
        )
    ).status_code == 403
    assert (
        await client.post(PATH + "/orders", headers=h, json={**body, "owner_id": str(uuid4())})
    ).status_code == 422
    assert (
        await client.post(PATH + "/orders", headers=h, json={**body, "total_amount": 1})
    ).status_code == 422
    order = (await client.post(PATH + "/orders", headers=h, json=body)).json()
    path = PATH + "/orders/" + order["id"] + "/verify"
    assert (await client.post(path, headers=h, json={"signature": "fake"})).status_code == 422
    assert verifier["calls"] == 0
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_ENABLED", "0")
    assert (await client.get(PATH + "/settings", headers=h)).status_code == 404
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_ENABLED", "1")
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED", "1")
    assert (await client.get(PATH + "/settings", headers=h)).status_code == 503
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_MAINNET_ENABLED", "0")
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_TEST_MODE", "0")
    assert (await client.get(PATH + "/settings", headers=h)).status_code == 503
    assert verifier["calls"] == 0


@pytest.mark.asyncio
async def test_expired_pending_can_be_reconciled_later(test_app, client, monkeypatch):
    _, _, verifier, headers = await setup(test_app, monkeypatch)
    h = headers[0]
    r = await client.post(
        PATH + "/orders", headers=h, json={"currency": "SOL", "idempotency_key": str(uuid4())}
    )
    assert r.status_code == 200, r.text
    order = r.json()
    async with test_app.state.sessionmaker() as s:
        row = await s.get(WebSubscriptionOrder, order["id"])
        row.expires_at = datetime.now(UTC) - timedelta(seconds=30)
        await s.commit()
    assert (await client.get(PATH + "/settings", headers=h)).json()["pending_order_id"] is None
    url = PATH + "/orders/" + order["id"]
    assert (await client.get(url, headers=h)).json()["status"] == "expired"
    assert (await client.post(url + "/verify", headers=h, json={})).json()["status"] == "expired"
    # Late proof is still checked with the immutable order, but doesn't
    # silently extend subscription after expiry. Operators can reconcile.
    verifier["proof"] = base58.b58encode(bytes([51]) * 64).decode()
    res = await client.post(url + "/verify", headers=h, json={})
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "reconciliation_required"
