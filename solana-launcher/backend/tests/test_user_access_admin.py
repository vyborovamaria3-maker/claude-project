import asyncio
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import jwt
import pytest
from app.api.v1.web_subscription_renewal_auth import AUD, ISS, RENEW_COOKIE, TTL
from app.core.security import create_access_token, get_password_hash
from app.core.user_access import generation_matches
from app.models.auth_log import AuthLog
from app.models.user import User
from sqlalchemy import select

KEY = "test-user-access-key-" + "c" * 36
PW = "x" * 32
ORIGIN = "https://localhost"


def headers(token):
    return {"Authorization": "Bearer " + token}


async def make_user(app, *, admin=False, email=None):
    async with app.state.sessionmaker() as s:
        user = User(
            email=email or f"{uuid4()}@example.com",
            hashed_password=get_password_hash(PW),
            is_superuser=admin,
            telegram_id=str(uuid4()),
            subscription_expires_at=datetime.now(UTC) + timedelta(days=5),
            nonce=12345,
            nonce_expires_at=datetime.now(UTC) + timedelta(minutes=3),
        )
        s.add(user)
        await s.commit()
        return user.id, user.email, user.subscription_expires_at


def body(active, expected, generation):
    return {
        "active": active, "expected_active": expected,
        "expected_generation": generation, "operator": "test-control",
    }


def legacy_token(uid, settings):
    now = datetime.now(UTC)
    return jwt.encode({
        "sub": uid, "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=10)).timestamp()), "jti": str(uuid4()),
    }, settings.secret_key, algorithm=settings.algorithm)


@pytest.mark.asyncio
async def test_disable_restore_revokes_legacy_and_new_tokens(client, test_app, monkeypatch):
    cfg = test_app.state.settings
    monkeypatch.setattr(cfg, "user_access_admin_key", KEY)
    uid, email, expiry = await make_user(test_app)
    legacy = legacy_token(uid, cfg)
    signed = create_access_token(subject=uid, settings=cfg)
    path = f"/api/v1/users/admin/{uid}/access"
    key = {"X-User-Access-Admin-Key": KEY}
    for token in (legacy, signed):
        assert (await client.get("/api/v1/users/access", headers=headers(token))).status_code == 200
    assert (await client.put(path, json=body(False, True, 0))).status_code == 403
    wrong = {"X-User-Access-Admin-Key": cfg.subscription_admin_key}
    assert (await client.put(path, json=body(False, True, 0), headers=wrong)).status_code == 403
    disabled = await client.put(path, json=body(False, True, 0), headers=key)
    assert disabled.status_code == 200, disabled.text
    assert disabled.json() == {"id": uid, "active": False, "generation": 1, "changed": True}
    for token in (legacy, signed):
        assert (await client.get("/api/v1/users/me", headers=headers(token))).status_code == 401
    assert (await client.post(
        "/api/v1/auth/login-json", json={"email": email, "password": PW}
    )).status_code == 401
    assert (await client.put(path, json=body(True, False, 0), headers=key)).status_code == 409
    assert (await client.put(path, json=body(True, True, 1), headers=key)).status_code == 409
    repeat = await client.put(path, json=body(False, False, 1), headers=key)
    assert repeat.status_code == 200 and repeat.json()["changed"] is False
    restored = await client.put(path, json=body(True, False, 1), headers=key)
    assert restored.status_code == 200 and restored.json()["generation"] == 2
    for token in (legacy, signed):
        assert (await client.get("/api/v1/users/access", headers=headers(token))).status_code == 401
    fresh = await client.post("/api/v1/auth/login-json", json={"email": email, "password": PW})
    assert fresh.status_code == 200, fresh.text
    fresh_token = fresh.json()["access_token"]
    assert (await client.get(
        "/api/v1/users/access", headers=headers(fresh_token)
    )).status_code == 200
    async with test_app.state.sessionmaker() as s:
        user = await s.get(User, uid)
        assert user is not None
        assert user.is_active is True and user.auth_generation == 2
        assert user.nonce is None and user.nonce_expires_at is None
        assert user.subscription_expires_at.replace(tzinfo=UTC) == expiry.replace(tzinfo=UTC)
        logs = (await s.scalars(select(AuthLog).where(AuthLog.user_id == uid))).all()
        assert {log.event_type for log in logs} >= {"account_disabled", "account_enabled"}
        assert sum(log.event_type in {"account_disabled", "account_enabled"} for log in logs) == 2


@pytest.mark.asyncio
async def test_protected_and_unconfigured_accounts(client, test_app, monkeypatch):
    cfg = test_app.state.settings
    uid, _, _ = await make_user(test_app, admin=True)
    path = f"/api/v1/users/admin/{uid}/access"
    key = {"X-User-Access-Admin-Key": KEY}
    assert (await client.put(path, json=body(False, True, 0), headers=key)).status_code == 503
    monkeypatch.setattr(cfg, "user_access_admin_key", KEY)
    assert (await client.put(path, json=body(False, True, 0), headers=key)).status_code == 403
    ordinary, _, _ = await make_user(test_app)
    monkeypatch.setattr(cfg, "user_access_protected_ids", ordinary)
    assert (await client.put(
        f"/api/v1/users/admin/{ordinary}/access", json=body(False, True, 0), headers=key
    )).status_code == 403
    monkeypatch.setattr(cfg, "user_access_protected_ids", "not-a-uuid")
    assert (await client.put(path, json=body(False, True, 0), headers=key)).status_code == 503
    monkeypatch.setattr(cfg, "user_access_protected_ids", "")
    assert (await client.put(
        f"/api/v1/users/admin/{uuid4()}/access", json=body(False, True, 0), headers=key
    )).status_code == 404


@pytest.mark.asyncio
async def test_renewal_cookie_cannot_resurrect(client, test_app, monkeypatch):
    cfg = test_app.state.settings
    monkeypatch.setattr(cfg, "user_access_admin_key", KEY)
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_ENABLED", "1")
    monkeypatch.setenv("POTAPOFF_WEB_SUBSCRIPTION_ORIGIN", ORIGIN)
    # A test-only endpoint mounts the real checkout authorization dependency,
    # independent of feature pricing/payment verifier configuration.
    from app.api.v1.web_subscription_renewal_auth import get_checkout_user
    from fastapi import Depends

    @test_app.get("/test-renewal")
    async def probe(user=Depends(get_checkout_user)):
        return {"id": user.id}

    uid, _, _ = await make_user(test_app)
    now = int(datetime.now(UTC).timestamp())
    old = jwt.encode({
        "aud": AUD, "iss": ISS, "scope": "renew", "sub": uid,
        "iat": now, "nbf": now, "exp": now + TTL, "jti": str(uuid4()),
    }, cfg.secret_key, algorithm=cfg.algorithm)
    cookie = {"Cookie": f"{RENEW_COOKIE}={old}"}
    assert (await client.get("/test-renewal", headers=cookie)).status_code == 200
    path = f"/api/v1/users/admin/{uid}/access"
    key = {"X-User-Access-Admin-Key": KEY}
    assert (await client.put(path, json=body(False, True, 0), headers=key)).status_code == 200
    assert (await client.get("/test-renewal", headers=cookie)).status_code == 401
    assert (await client.put(path, json=body(True, False, 1), headers=key)).status_code == 200
    assert (await client.get("/test-renewal", headers=cookie)).status_code == 401


def test_generation_strict_numeric_types():
    assert generation_matches({}, 0)
    assert not generation_matches({}, 1)
    assert generation_matches({"auth_generation": 2}, 2)
    for invalid in (False, True, "2", 2.0, None, -1):
        assert not generation_matches({"auth_generation": invalid}, 2)


@pytest.mark.asyncio
async def test_protect_disabled_identity_and_wallet_nonce(client, test_app, monkeypatch):
    from app.services.auth import merge_user_records

    cfg = test_app.state.settings
    monkeypatch.setattr(cfg, "user_access_admin_key", KEY)
    target_id, _, _ = await make_user(test_app)
    source_id, _, _ = await make_user(test_app)
    async with test_app.state.sessionmaker() as s:
        src = await s.get(User, source_id)
        assert src is not None
        src.wallet_address = "11111111111111111111111111111111"
        await s.commit()
    path = f"/api/v1/users/admin/{source_id}/access"
    key = {"X-User-Access-Admin-Key": KEY}
    assert (await client.put(path, json=body(False, True, 0), headers=key)).status_code == 200
    response = await client.post("/api/v1/auth/phantom/nonce", json={
        "wallet_address": "11111111111111111111111111111111",
    })
    assert response.status_code == 401, response.text
    async with test_app.state.sessionmaker() as s:
        src = await s.get(User, source_id)
        dst = await s.get(User, target_id)
        assert src is not None and dst is not None
        with pytest.raises(ValueError):
            merge_user_records(dst, src)
    assert (await client.put(path, json=body(True, False, 1), headers=key)).status_code == 200
    async with test_app.state.sessionmaker() as s:
        src = await s.get(User, source_id)
        dst = await s.get(User, target_id)
        assert src is not None and dst is not None
        with pytest.raises(ValueError):
            merge_user_records(dst, src)


@pytest.mark.asyncio
async def test_real_postgres_concurrent_generation_cas(test_app, monkeypatch):
    """Two independent transactions contend for the same synthetic account."""
    if os.getenv("POTAPOFF_ACCESS_TEST_POSTGRES") != "1":
        pytest.skip("isolated PostgreSQL fixture not enabled")
    from app.main import create_app
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    dsn = "postgresql+asyncpg://fixture:fixture@127.0.0.1:5432/fixture"
    schema = "access_race_" + uuid4().hex
    management = create_async_engine(dsn)
    async with management.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(dsn, connect_args={"server_settings": {"search_path": schema}})
    try:
        async with engine.begin() as conn:
            await conn.run_sync(User.__table__.create)
            await conn.run_sync(AuthLog.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        cfg = test_app.state.settings
        monkeypatch.setattr(cfg, "user_access_admin_key", KEY)
        app = create_app(settings=cfg, engine=engine, sessionmaker=sessions)
        uid, _, _ = await make_user(app)
        path = f"/api/v1/users/admin/{uid}/access"
        key = {"X-User-Access-Admin-Key": KEY}
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as api:
            outcomes = await asyncio.gather(*[
                api.put(path, json=body(False, True, 0), headers=key)
                for _ in range(2)
            ])
        assert sorted(response.status_code for response in outcomes) == [200, 409]
        async with sessions() as session:
            user = await session.get(User, uid)
            assert user is not None
            assert not user.is_active and user.auth_generation == 1
            logs = (await session.scalars(
                select(AuthLog).where(AuthLog.user_id == uid)
            )).all()
            assert [log.event_type for log in logs] == ["account_disabled"]
    finally:
        await engine.dispose()
        async with management.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await management.dispose()
