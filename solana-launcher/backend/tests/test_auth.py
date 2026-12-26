import hashlib
import hmac
import json
import time
from urllib.parse import urlencode, urlsplit

import base58
import pytest
from app.models.user import User
from app.services.auth import parse_telegram_init_data, verify_telegram_init_data
from nacl.signing import SigningKey
from sqlalchemy import select


def signed_telegram_init_data(bot_token: str, user: dict) -> str:
    payload = {
        "auth_date": str(int(time.time())),
        "query_id": "test-query",
        "user": json.dumps(user, separators=(",", ":")),
    }
    data_check_string = "\n".join(f"{key}={value}" for key, value in sorted(payload.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()
    payload["hash"] = hmac.new(
        secret, data_check_string.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return urlencode(payload)


def signed_telegram_init_data_at(
    bot_token: str, user: dict, auth_timestamp: int
) -> str:
    payload = {
        "auth_date": str(auth_timestamp),
        "query_id": "test-query",
        "user": json.dumps(user, separators=(",", ":")),
    }
    data_check_string = "\n".join(
        f"{key}={value}" for key, value in sorted(payload.items())
    )
    secret = hmac.new(
        b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256
    ).digest()
    payload["hash"] = hmac.new(
        secret, data_check_string.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return urlencode(payload)


def test_telegram_init_data_rejects_duplicate_fields():
    with pytest.raises(ValueError, match="duplicate"):
        parse_telegram_init_data("auth_date=1&auth_date=2&hash=abc")


def test_telegram_init_data_rejects_oversized_and_malformed_payloads():
    with pytest.raises(ValueError, match="length"):
        parse_telegram_init_data("a" * 4097)
    with pytest.raises(ValueError):
        parse_telegram_init_data("auth_date")


def test_telegram_init_data_rejects_future_auth_date():
    token = "123456:test-token"
    init_data = signed_telegram_init_data_at(
        token,
        {"id": 42, "username": "future"},
        int(time.time()) + 120,
    )
    with pytest.raises(ValueError, match="future"):
        verify_telegram_init_data(
            init_data=init_data,
            bot_token=token,
            max_age_hours=24,
        )


@pytest.mark.parametrize(
    "user",
    [
        [],
        {"id": 0},
        {"id": -1},
        {"id": "42"},
        {"id": True},
    ],
)
def test_telegram_init_data_rejects_invalid_user_identity(user):
    token = "123456:test-token"
    init_data = signed_telegram_init_data_at(token, user, int(time.time()))
    with pytest.raises(ValueError, match="user"):
        verify_telegram_init_data(
            init_data=init_data,
            bot_token=token,
            max_age_hours=24,
        )


@pytest.mark.parametrize("max_age_hours", [0, -1, True, 1.5])
def test_telegram_init_data_rejects_invalid_max_age(max_age_hours):
    from app.services.auth import verify_telegram_init_data

    with pytest.raises(ValueError, match="positive integer"):
        verify_telegram_init_data(
            init_data="auth_date=1&hash=invalid",
            bot_token="123456:test-token",
            max_age_hours=max_age_hours,
        )


@pytest.mark.parametrize("auth_date", ["not-a-timestamp", str(10**1000)])
def test_telegram_init_data_rejects_malformed_or_out_of_range_timestamp(auth_date):
    from app.services.auth import verify_telegram_init_data

    with pytest.raises(ValueError, match="Invalid auth_date"):
        verify_telegram_init_data(
            init_data=f"auth_date={auth_date}&hash=invalid",
            bot_token="123456:test-token",
            max_age_hours=24,
        )


@pytest.mark.asyncio
async def test_telegram_callback_is_rate_limited(client, test_app):
    from app.core.rate_limit import RateLimiter

    test_app.state.settings.telegram_bot_token = "123456:test-token"
    test_app.state.settings.auth_verify_rate_limit = 1
    test_app.state.settings.auth_rate_limit_window_seconds = 60
    test_app.state.rate_limiter = RateLimiter()
    init_data = signed_telegram_init_data(
        test_app.state.settings.telegram_bot_token,
        {"id": 1003, "username": "callback-limited"},
    )

    first = await client.post("/api/v1/auth/telegram/callback", json={"init_data": init_data})
    second = await client.post("/api/v1/auth/telegram/callback", json={"init_data": init_data})

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.headers["retry-after"]


@pytest.mark.asyncio
async def test_auth_rate_limit_fails_closed_when_shared_backend_missing_in_production(
    client, test_app
):
    from app.core.rate_limit import RateLimiter

    test_app.state.settings.environment = "production"
    test_app.state.rate_limiter = RateLimiter(None)

    response = await client.post(
        "/api/v1/auth/telegram/verify",
        json={"init_data": "auth_date=1&hash=invalid"},
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Authentication rate limiter unavailable"
    assert response.headers["retry-after"] == "30"


@pytest.mark.asyncio
async def test_auth_rate_limit_fails_closed_when_redis_is_offline_in_production(
    client, test_app
):
    from app.core.rate_limit import RateLimiter

    class BrokenRedis:
        async def eval(self, *_args):
            raise ConnectionError("redis offline")

    test_app.state.settings.environment = " Production "
    test_app.state.rate_limiter = RateLimiter(BrokenRedis())

    response = await client.post(
        "/api/v1/auth/telegram/verify",
        json={"init_data": "auth_date=1&hash=invalid"},
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Authentication rate limiter unavailable"
    assert response.headers["retry-after"] == "30"


@pytest.mark.asyncio
async def test_register_login_and_me(client, test_app):
    payload = {
        "email": "user@example.com",
        "full_name": "Test User",
        "password": "supersecret123",
    }
    register_response = await client.post("/api/v1/auth/register", json=payload)
    assert register_response.status_code == 201
    assert register_response.json()["email"] == payload["email"]

    login_response = await client.post(
        "/api/v1/auth/login-json",
        json={"email": payload["email"], "password": payload["password"]},
    )
    assert login_response.status_code == 200
    token = login_response.json()["access_token"]

    me_response = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})
    assert me_response.status_code == 200
    assert me_response.json()["email"] == payload["email"]


@pytest.mark.asyncio
async def test_inactive_user_cannot_login_with_password(client, test_app):
    payload = {
        "email": "inactive@example.com",
        "full_name": "Inactive User",
        "password": "supersecret123",
    }
    created = await client.post("/api/v1/auth/register", json=payload)
    assert created.status_code == 201

    async with test_app.state.sessionmaker() as session:
        user = await session.scalar(
            select(User).where(User.email == payload["email"])
        )
        user.is_active = False
        await session.commit()

    login = await client.post(
        "/api/v1/auth/login-json",
        json={"email": payload["email"], "password": payload["password"]},
    )
    assert login.status_code == 401


@pytest.mark.asyncio
async def test_inactive_wallet_user_cannot_authenticate(client, test_app):
    signing_key = SigningKey(bytes([3]) * 32)
    wallet_address = base58.b58encode(bytes(signing_key.verify_key)).decode("ascii")
    nonce_response = await client.post(
        "/api/v1/auth/phantom/nonce",
        json={"wallet_address": wallet_address},
    )
    assert nonce_response.status_code == 200
    nonce_body = nonce_response.json()

    async with test_app.state.sessionmaker() as session:
        user = await session.scalar(
            select(User).where(User.wallet_address == wallet_address)
        )
        user.is_active = False
        await session.commit()

    signature = base58.b58encode(
        signing_key.sign(nonce_body["message"].encode("utf-8")).signature
    ).decode("ascii")
    response = await client.post(
        "/api/v1/auth/phantom/verify",
        json={
            "wallet_address": wallet_address,
            "nonce": nonce_body["nonce"],
            "signature": signature,
        },
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid credentials"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "endpoint", ["/api/v1/auth/telegram/verify", "/api/v1/auth/telegram/callback"]
)
async def test_inactive_telegram_user_cannot_authenticate(client, test_app, endpoint):
    test_app.state.settings.telegram_bot_token = "123456:test-token"
    async with test_app.state.sessionmaker() as session:
        session.add(
            User(
                telegram_id="424242",
                telegram_username="disabled",
                is_active=False,
            )
        )
        await session.commit()

    init_data = signed_telegram_init_data(
        test_app.state.settings.telegram_bot_token,
        {"id": 424242, "username": "disabled"},
    )
    response = await client.post(endpoint, json={"init_data": init_data})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid credentials"


@pytest.mark.asyncio
async def test_phantom_nonce_creates_wallet_user(client, test_app):
    wallet_address = "11111111111111111111111111111111"

    response = await client.post(
        "/api/v1/auth/phantom/nonce", json={"wallet_address": wallet_address}
    )
    assert response.status_code == 200

    body = response.json()
    assert body["nonce"] >= 10_000_000
    assert body["message"]
    assert body["expires_at"]

    async with test_app.state.sessionmaker() as session:
        result = await session.execute(select(User).where(User.wallet_address == wallet_address))
        user = result.scalar_one_or_none()

    assert user is not None
    assert user.nonce == body["nonce"]


@pytest.mark.asyncio
async def test_phantom_nonce_is_consumed_atomically_once(test_app):
    from datetime import UTC, datetime, timedelta

    from app.services.auth import consume_phantom_nonce

    nonce = 76543210
    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        user = User(
            wallet_address="11111111111111111111111111111112",
            nonce=nonce,
            nonce_expires_at=now + timedelta(minutes=5),
            is_active=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)

        first = await consume_phantom_nonce(
            session, user_id=user.id, nonce=nonce, now=now
        )
        await session.commit()
        second = await consume_phantom_nonce(
            session, user_id=user.id, nonce=nonce, now=now
        )
        await session.commit()

    assert first is True
    assert second is False


@pytest.mark.asyncio
async def test_phantom_nonce_consume_rejects_wrong_or_expired_nonce(test_app):
    from datetime import UTC, datetime, timedelta

    from app.services.auth import consume_phantom_nonce

    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        user = User(
            wallet_address="11111111111111111111111111111113",
            nonce=87654321,
            nonce_expires_at=now - timedelta(seconds=1),
            is_active=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)

        wrong_nonce = await consume_phantom_nonce(
            session, user_id=user.id, nonce=87654322, now=now
        )
        expired_nonce = await consume_phantom_nonce(
            session, user_id=user.id, nonce=87654321, now=now
        )

    assert wrong_nonce is False
    assert expired_nonce is False


@pytest.mark.asyncio
async def test_phantom_invalid_signature_does_not_consume_nonce(client, test_app):
    signing_key = SigningKey(b"\x02" * 32)
    wallet_address = base58.b58encode(bytes(signing_key.verify_key)).decode("ascii")
    nonce_response = await client.post(
        "/api/v1/auth/phantom/nonce",
        json={"wallet_address": wallet_address},
    )
    assert nonce_response.status_code == 200
    nonce = nonce_response.json()["nonce"]

    invalid = await client.post(
        "/api/v1/auth/phantom/verify",
        json={
            "wallet_address": wallet_address,
            "nonce": nonce,
            "signature": base58.b58encode(b"\x00" * 64).decode("ascii"),
        },
    )
    assert invalid.status_code == 401

    async with test_app.state.sessionmaker() as session:
        user = await session.scalar(
            select(User).where(User.wallet_address == wallet_address)
        )
        assert user is not None
        assert user.nonce == nonce
        assert user.nonce_expires_at is not None


@pytest.mark.asyncio
async def test_phantom_signature_is_valid_once(client):
    signing_key = SigningKey(b"\x01" * 32)
    wallet_address = base58.b58encode(bytes(signing_key.verify_key)).decode("ascii")
    nonce_response = await client.post(
        "/api/v1/auth/phantom/nonce",
        json={"wallet_address": wallet_address},
    )
    assert nonce_response.status_code == 200
    nonce_body = nonce_response.json()
    signature = base58.b58encode(
        signing_key.sign(nonce_body["message"].encode("utf-8")).signature
    ).decode("ascii")
    payload = {
        "wallet_address": wallet_address,
        "nonce": nonce_body["nonce"],
        "signature": signature,
    }

    verified = await client.post("/api/v1/auth/phantom/verify", json=payload)
    assert verified.status_code == 200
    assert verified.json()["access_token"]

    replay = await client.post("/api/v1/auth/phantom/verify", json=payload)
    assert replay.status_code == 401
    assert replay.json()["detail"] == "Invalid credentials"


@pytest.mark.asyncio
async def test_telegram_user_get_or_create_is_idempotent(test_app):
    from app.services.auth import get_or_create_telegram_user
    from sqlalchemy import func, select

    async with test_app.state.sessionmaker() as session:
        first = await get_or_create_telegram_user(
            session,
            telegram_id="987654321",
            username="first_name",
            first_name="First",
        )
        await session.commit()
        first_id = first.id

        second = await get_or_create_telegram_user(
            session,
            telegram_id="987654321",
            username="updated_name",
            first_name="Updated",
        )
        await session.commit()

        count = await session.scalar(
            select(func.count()).select_from(User).where(User.telegram_id == "987654321")
        )

    assert second.id == first_id
    assert second.telegram_username == "updated_name"
    assert second.first_name == "Updated"
    assert count == 1


@pytest.mark.asyncio
async def test_telegram_callback_rejects_unsigned_identity(client):
    response = await client.post(
        "/api/v1/auth/telegram/callback",
        json={"telegram_id": 42, "username": "attacker"},
    )

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_telegram_callback_requires_signed_init_data(client, test_app):
    response = await client.post(
        "/api/v1/auth/telegram/callback",
        json={"init_data": "user=%7B%22id%22%3A42%7D&auth_date=1&hash=bad"},
    )

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_telegram_callback_accepts_signed_init_data_without_tokenized_redirect(
    client, test_app
):
    test_app.state.settings.telegram_bot_token = "123456:test-token"
    init_data = signed_telegram_init_data(
        test_app.state.settings.telegram_bot_token,
        {"id": 42, "username": "ada", "first_name": "Ada"},
    )

    response = await client.post("/api/v1/auth/telegram/callback", json={"init_data": init_data})

    assert response.status_code == 200
    body = response.json()
    assert body["access_token"]
    redirect = urlsplit(body["redirect_url"])
    assert redirect.query == ""
    assert redirect.fragment == ""
    assert body["access_token"] not in body["redirect_url"]


@pytest.mark.asyncio
async def test_register_password_rejects_legacy_fixed_dev_header(client):
    response = await client.post(
        "/api/v1/auth/register-password",
        headers={"X-Dev-Internal": "miniapp-subscription"},
        json={
            "telegram_id": 4242,
            "login": "paid_user",
            "password": "p" * 32,
            "telegram_username": "paid_user",
        },
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Invalid API key"


@pytest.mark.asyncio
async def test_register_password_rejects_backend_intelligence_key(client, test_app):
    response = await client.post(
        "/api/v1/auth/register-password",
        headers={"X-API-Key": test_app.state.settings.backend_api_key},
        json={
            "telegram_id": 4343,
            "login": "paid_user_2",
            "password": "q" * 32,
            "telegram_username": "paid_user_2",
        },
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Invalid API key"


@pytest.mark.asyncio
async def test_register_password_accepts_only_subscription_internal_key(client, test_app):
    response = await client.post(
        "/api/v1/auth/register-password",
        headers={"X-API-Key": test_app.state.settings.subscription_internal_key},
        json={
            "telegram_id": 4444,
            "login": "paid_user_3",
            "password": "r" * 32,
            "telegram_username": "paid_user_3",
        },
    )

    assert response.status_code == 200
    assert response.json()["status"] == "success"


@pytest.mark.asyncio
async def test_paid_login_profile_accepts_username_identity_without_exposing_credentials(
    client, test_app
):
    from app.core.security import get_password_hash

    password = "A" * 32
    async with test_app.state.sessionmaker() as session:
        session.add(
            User(
                email="paid_profile_user",
                hashed_password=get_password_hash(password),
                is_active=True,
            )
        )
        await session.commit()
    login = await client.post(
        "/api/v1/auth/login-password",
        json={"login": "paid_profile_user", "password": password},
    )
    assert login.status_code == 200
    token = login.json()["access_token"]
    response = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json()["email"] == "paid_profile_user"
    assert "hashed_password" not in response.json()
    assert token not in response.text


@pytest.mark.asyncio
async def test_inactive_user_cannot_login_with_legacy_password_endpoint(client, test_app):
    from datetime import UTC, datetime, timedelta

    from app.core.security import get_password_hash

    password = "A" * 32
    async with test_app.state.sessionmaker() as session:
        session.add(
            User(
                email="inactive_legacy_login",
                hashed_password=get_password_hash(password),
                subscription_expires_at=datetime.now(UTC) + timedelta(days=30),
                is_active=False,
            )
        )
        await session.commit()

    response = await client.post(
        "/api/v1/auth/login-password",
        json={"login": "inactive_legacy_login", "password": password},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid password"


@pytest.mark.asyncio
async def test_register_password_cannot_modify_inactive_account(client, test_app):
    from datetime import UTC, datetime, timedelta

    from app.core.security import get_password_hash

    old_password_hash = get_password_hash("B" * 32)
    old_expiry = datetime.now(UTC) + timedelta(days=5)
    async with test_app.state.sessionmaker() as session:
        session.add(
            User(
                telegram_id="454545",
                email="disabled_legacy",
                hashed_password=old_password_hash,
                subscription_expires_at=old_expiry,
                is_active=False,
            )
        )
        await session.commit()

    response = await client.post(
        "/api/v1/auth/register-password",
        headers={"X-API-Key": test_app.state.settings.subscription_internal_key},
        json={
            "telegram_id": 454545,
            "login": "disabled_legacy",
            "password": "C" * 32,
            "telegram_username": "disabled_legacy",
        },
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "Account is inactive"

    async with test_app.state.sessionmaker() as session:
        user = await session.scalar(
            select(User).where(User.telegram_id == "454545")
        )
        assert user is not None
        assert user.hashed_password == old_password_hash
        assert user.subscription_expires_at.replace(tzinfo=UTC) == old_expiry
        assert user.is_active is False


@pytest.mark.asyncio
async def test_inactive_user_nonce_cannot_be_consumed(test_app):
    from datetime import UTC, datetime, timedelta

    from app.services.auth import consume_phantom_nonce

    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        user = User(
            nonce=12345678,
            nonce_expires_at=now + timedelta(minutes=5),
            is_active=False,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        assert not await consume_phantom_nonce(
            session, user_id=user.id, nonce=12345678, now=now
        )
        await session.refresh(user)
        assert user.nonce == 12345678


@pytest.mark.parametrize("skew,accepted", [(30, True), (31, False)])
def test_telegram_clock_skew_boundary(monkeypatch, skew, accepted):
    from datetime import UTC, datetime, timedelta

    from app.services import auth as auth_service

    now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    monkeypatch.setattr(auth_service, "_utcnow", lambda: now)
    token = "123456:test-token"
    init_data = signed_telegram_init_data_at(
        token, {"id": 1002}, int((now + timedelta(seconds=skew)).timestamp())
    )
    if accepted:
        user, _ = verify_telegram_init_data(
            init_data=init_data, bot_token=token, max_age_hours=24
        )
        assert user["id"] == 1002
    else:
        with pytest.raises(ValueError, match="future"):
            verify_telegram_init_data(
                init_data=init_data, bot_token=token, max_age_hours=24
            )
