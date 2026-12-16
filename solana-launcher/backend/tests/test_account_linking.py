import base64
import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode

import base58
import pytest
from app.models.auth_log import AuthLog
from app.models.subscription_order import SubscriptionOrder
from app.models.telegram_invite_consent import TelegramInviteConsent, TelegramInviteJob
from app.models.telegram_invite_session import TelegramInviteSession
from app.models.user import User
from app.services.auth import build_phantom_message
from app.services.telegram_invite_vault import decrypt_session, encrypt_session
from nacl.signing import SigningKey
from sqlalchemy import select


async def _register_and_login(client, email: str) -> dict[str, str]:
    payload = {
        "email": email,
        "full_name": "Account Link Test",
        "password": "supersecret123",
    }
    registered = await client.post("/api/v1/auth/register", json=payload)
    assert registered.status_code == 201
    logged_in = await client.post(
        "/api/v1/auth/login-json",
        json={"email": email, "password": payload["password"]},
    )
    assert logged_in.status_code == 200
    return {"Authorization": f"Bearer {logged_in.json()['access_token']}"}


def _wallet_proof(test_app, signing_key: SigningKey, nonce: int):
    wallet_address = base58.b58encode(bytes(signing_key.verify_key)).decode("ascii")
    expires_at = datetime.now(UTC) + timedelta(minutes=5)
    message = build_phantom_message(
        app_name=test_app.state.settings.app_name,
        wallet_address=wallet_address,
        nonce=nonce,
        expires_at=expires_at,
    )
    signature = base58.b58encode(
        signing_key.sign(message.encode("utf-8")).signature
    ).decode("ascii")
    return wallet_address, expires_at, signature


def _signed_telegram_init_data(bot_token: str, user: dict) -> str:
    fields = {
        "auth_date": str(int(datetime.now(UTC).timestamp())),
        "query_id": "account-link-test",
        "user": json.dumps(user, separators=(",", ":")),
    }
    data_check_string = "\n".join(
        f"{key}={value}" for key, value in sorted(fields.items())
    )
    secret = hmac.new(
        b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256
    ).digest()
    fields["hash"] = hmac.new(
        secret, data_check_string.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return urlencode(fields)


@pytest.mark.asyncio
async def test_wallet_account_merge_preserves_entitlement_audit_and_telegram_data(client, test_app):
    headers = await _register_and_login(client, "target@example.com")
    vault_key = base64.b64encode(b"v" * 32).decode("ascii")
    test_app.state.settings.tginvite_session_encryption_key = vault_key
    test_app.state.settings.tginvite_session_previous_keys = ""

    signing_key = SigningKey(bytes([11]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(test_app, signing_key, 12345678)
    source_expiry = datetime.now(UTC) + timedelta(days=60)
    target_expiry = datetime.now(UTC) + timedelta(days=10)
    source_login = datetime.now(UTC) - timedelta(days=1)
    target_login = source_login - timedelta(days=1)
    stored_session = {
        "api_id": 12345,
        "api_hash": "a" * 32,
        "session_string": "encrypted-session-payload",
    }

    async with test_app.state.sessionmaker() as session:
        target = (
            await session.execute(
                select(User).where(User.email == "target@example.com")
            )
        ).scalar_one()
        test_app.state.settings.tginvite_consent_bot_id = "123456789"
        test_app.state.settings.tginvite_consent_chat_bindings = json.dumps(
            {"-100123456": target.id}
        )
        target.subscription_expires_at = target_expiry
        target.last_login_at = target_login
        target.last_ip = "192.0.2.1"
        source = User(
            wallet_address=wallet_address,
            nonce=12345678,
            nonce_expires_at=nonce_expires,
            subscription_expires_at=source_expiry,
            last_login_at=source_login,
            last_ip=None,
            ip_addresses=["203.0.113.8"],
            is_active=True,
        )
        session.add(source)
        await session.flush()
        source_id = source.id

        consent = TelegramInviteConsent(
            owner_id=source_id,
            destination_chat_id="-100123456",
            recipient_digest="a" * 64,
            proof_kind="telegram_bot_start",
            proof_digest="b" * 64,
            verified_at=datetime.now(UTC),
        )
        session.add(consent)
        await session.flush()
        job = TelegramInviteJob(
            owner_id=source_id,
            consent_id=consent.id,
            destination_chat_id="-100123456",
            idempotency_key="merge-account-job-0001",
            status="blocked_transport",
        )
        session.add_all([
            job,
            AuthLog(
                user_id=source_id,
                event_type="telegram_login",
                provider="telegram",
                success=True,
                telegram_id="424242",
            ),
            TelegramInviteSession(
                owner_id=source_id,
                encrypted_payload=encrypt_session(source_id, stored_session, vault_key),
                generation=4,
            ),
        ])
        await session.commit()

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 12345678,
            "signature": signature,
        },
    )
    assert response.status_code == 200, response.text
    target_id = response.json()["id"]

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is None
        target = await session.get(User, target_id)
        assert target is not None
        assert target.wallet_address == wallet_address
        assert target.subscription_expires_at.replace(tzinfo=UTC) == source_expiry
        assert target.last_login_at.replace(tzinfo=UTC) == source_login
        assert target.last_ip == "192.0.2.1"

        moved_log = (
            await session.execute(
                select(AuthLog).where(
                    AuthLog.event_type == "telegram_login",
                    AuthLog.telegram_id == "424242",
                )
            )
        ).scalar_one()
        assert moved_log.user_id == target_id

        link_event = (
            await session.execute(
                select(AuthLog)
                .where(
                    AuthLog.event_type == "link_wallet",
                    AuthLog.wallet_address == wallet_address,
                )
                .order_by(AuthLog.created_at.desc())
                .limit(1)
            )
        ).scalar_one()
        assert link_event.user_id == target_id
        assert link_event.meta["merged_source_user_id"] == source_id

        moved_consent = (
            await session.execute(
                select(TelegramInviteConsent).where(
                    TelegramInviteConsent.proof_digest == "b" * 64
                )
            )
        ).scalar_one()
        assert moved_consent.owner_id == target_id

        moved_job = (
            await session.execute(
                select(TelegramInviteJob).where(
                    TelegramInviteJob.idempotency_key == "merge-account-job-0001"
                )
            )
        ).scalar_one()
        assert moved_job.owner_id == target_id

        moved_session = (
            await session.execute(
                select(TelegramInviteSession).where(
                    TelegramInviteSession.owner_id == target_id
                )
            )
        ).scalar_one()
        assert moved_session.generation == 4
        assert decrypt_session(
            target_id, moved_session.encrypted_payload, vault_key
        ) == stored_session


@pytest.mark.asyncio
async def test_wallet_link_refuses_to_absorb_account_with_multiple_credentials(client, test_app):
    headers = await _register_and_login(client, "safe-target@example.com")
    signing_key = SigningKey(bytes([12]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(test_app, signing_key, 23456789)

    async with test_app.state.sessionmaker() as session:
        source = User(
            email="source@example.com",
            hashed_password="existing-password-hash",
            wallet_address=wallet_address,
            nonce=23456789,
            nonce_expires_at=nonce_expires,
            is_active=True,
        )
        session.add(source)
        await session.commit()
        source_id = source.id

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 23456789,
            "signature": signature,
        },
    )
    assert response.status_code == 409

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is not None
        target = (
            await session.execute(
                select(User).where(User.email == "safe-target@example.com")
            )
        ).scalar_one()
        assert target.wallet_address is None


@pytest.mark.asyncio
async def test_inactive_wallet_account_cannot_be_linked(client, test_app):
    headers = await _register_and_login(client, "inactive-wallet-target@example.com")
    signing_key = SigningKey(bytes([13]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(test_app, signing_key, 34567890)

    async with test_app.state.sessionmaker() as session:
        source = User(
            wallet_address=wallet_address,
            nonce=34567890,
            nonce_expires_at=nonce_expires,
            is_active=False,
        )
        session.add(source)
        await session.commit()
        source_id = source.id

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 34567890,
            "signature": signature,
        },
    )
    assert response.status_code == 401

    async with test_app.state.sessionmaker() as session:
        source = await session.get(User, source_id)
        assert source is not None
        assert source.is_active is False
        target = (
            await session.execute(
                select(User).where(User.email == "inactive-wallet-target@example.com")
            )
        ).scalar_one()
        assert target.wallet_address is None


@pytest.mark.asyncio
async def test_inactive_telegram_account_cannot_be_linked(client, test_app):
    headers = await _register_and_login(client, "inactive-telegram-target@example.com")
    bot_token = "123456:test-token"
    test_app.state.settings.telegram_bot_token = bot_token
    async with test_app.state.sessionmaker() as session:
        source = User(telegram_id="515151", is_active=False)
        session.add(source)
        await session.commit()
        source_id = source.id

    init_data = _signed_telegram_init_data(
        bot_token, {"id": 515151, "username": "disabled"}
    )
    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={"init_data": init_data},
    )
    assert response.status_code == 401

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is not None
        target = (
            await session.execute(
                select(User).where(User.email == "inactive-telegram-target@example.com")
            )
        ).scalar_one()
        assert target.telegram_id is None


@pytest.mark.asyncio
async def test_telegram_link_cannot_silently_replace_existing_identity(client, test_app):
    headers = await _register_and_login(client, "telegram-replace-target@example.com")
    bot_token = "123456:test-token"
    test_app.state.settings.telegram_bot_token = bot_token
    async with test_app.state.sessionmaker() as session:
        target = (
            await session.execute(
                select(User).where(User.email == "telegram-replace-target@example.com")
            )
        ).scalar_one()
        target.telegram_id = "616161"
        await session.commit()

    init_data = _signed_telegram_init_data(
        bot_token, {"id": 717171, "username": "replacement"}
    )
    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={"init_data": init_data},
    )
    assert response.status_code == 409

    async with test_app.state.sessionmaker() as session:
        target = (
            await session.execute(
                select(User).where(User.email == "telegram-replace-target@example.com")
            )
        ).scalar_one()
        assert target.telegram_id == "616161"


@pytest.mark.asyncio
async def test_invalid_wallet_signature_does_not_merge_or_delete_source(client, test_app):
    headers = await _register_and_login(client, "invalid-signature-target@example.com")
    signing_key = SigningKey(bytes([14]) * 32)
    wallet_address, nonce_expires, _valid_signature = _wallet_proof(
        test_app, signing_key, 45678901
    )
    invalid_signature = base58.b58encode(bytes([0]) * 64).decode("ascii")

    async with test_app.state.sessionmaker() as session:
        source = User(
            wallet_address=wallet_address,
            nonce=45678901,
            nonce_expires_at=nonce_expires,
            is_active=True,
        )
        session.add(source)
        await session.commit()
        source_id = source.id

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 45678901,
            "signature": invalid_signature,
        },
    )
    assert response.status_code == 401

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is not None
        target = (
            await session.execute(
                select(User).where(User.email == "invalid-signature-target@example.com")
            )
        ).scalar_one()
        assert target.wallet_address is None


@pytest.mark.asyncio
async def test_merge_refuses_two_telegram_sessions_without_deleting_either(client, test_app):
    headers = await _register_and_login(client, "two-sessions-target@example.com")
    vault_key = base64.b64encode(b"w" * 32).decode("ascii")
    test_app.state.settings.tginvite_session_encryption_key = vault_key
    signing_key = SigningKey(bytes([15]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(
        test_app, signing_key, 56789012
    )
    target_payload = {
        "api_id": 11111,
        "api_hash": "t" * 32,
        "session_string": "target-session",
    }
    source_payload = {
        "api_id": 22222,
        "api_hash": "s" * 32,
        "session_string": "source-session",
    }

    async with test_app.state.sessionmaker() as session:
        target = (
            await session.execute(
                select(User).where(User.email == "two-sessions-target@example.com")
            )
        ).scalar_one()
        source = User(
            wallet_address=wallet_address,
            nonce=56789012,
            nonce_expires_at=nonce_expires,
            is_active=True,
        )
        session.add(source)
        await session.flush()
        target_id = target.id
        source_id = source.id
        session.add_all([
            TelegramInviteSession(
                owner_id=target_id,
                encrypted_payload=encrypt_session(target_id, target_payload, vault_key),
                generation=2,
            ),
            TelegramInviteSession(
                owner_id=source_id,
                encrypted_payload=encrypt_session(source_id, source_payload, vault_key),
                generation=3,
            ),
        ])
        await session.commit()

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 56789012,
            "signature": signature,
        },
    )
    assert response.status_code == 409

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is not None
        target = await session.get(User, target_id)
        assert target is not None
        assert target.wallet_address is None
        rows = list(
            (
                await session.execute(
                    select(TelegramInviteSession).where(
                        TelegramInviteSession.owner_id.in_([target_id, source_id])
                    )
                )
            ).scalars().all()
        )
        payloads = {
            row.owner_id: decrypt_session(row.owner_id, row.encrypted_payload, vault_key)
            for row in rows
        }
        assert payloads == {target_id: target_payload, source_id: source_payload}


@pytest.mark.asyncio
async def test_telegram_link_rejects_boolean_user_id(client, test_app):
    headers = await _register_and_login(client, "bad-telegram-id-target@example.com")
    bot_token = "123456:test-token"
    test_app.state.settings.telegram_bot_token = bot_token
    init_data = _signed_telegram_init_data(bot_token, {"id": True, "username": "bad"})

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={"init_data": init_data},
    )
    assert response.status_code == 401

    async with test_app.state.sessionmaker() as session:
        target = (
            await session.execute(
                select(User).where(User.email == "bad-telegram-id-target@example.com")
            )
        ).scalar_one()
        assert target.telegram_id is None


@pytest.mark.asyncio
async def test_telegram_account_merge_preserves_subscription_entitlement(client, test_app):
    headers = await _register_and_login(client, "telegram-merge-target@example.com")
    bot_token = "123456:test-token"
    test_app.state.settings.telegram_bot_token = bot_token
    source_expiry = datetime.now(UTC) + timedelta(days=45)

    async with test_app.state.sessionmaker() as session:
        source = User(
            telegram_id="818181",
            subscription_expires_at=source_expiry,
            is_active=True,
        )
        session.add(source)
        await session.commit()
        source_id = source.id

    init_data = _signed_telegram_init_data(
        bot_token, {"id": 818181, "username": "linked_user"}
    )
    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={"init_data": init_data},
    )
    assert response.status_code == 200, response.text
    target_id = response.json()["id"]

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is None
        target = await session.get(User, target_id)
        assert target is not None
        assert target.telegram_id == "818181"
        assert target.subscription_expires_at.replace(tzinfo=UTC) == source_expiry


@pytest.mark.asyncio
async def test_merge_requires_active_telegram_chat_binding_to_follow_target(client, test_app):
    headers = await _register_and_login(client, "binding-mismatch-target@example.com")
    signing_key = SigningKey(bytes([16]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(
        test_app, signing_key, 67890123
    )

    async with test_app.state.sessionmaker() as session:
        target = (
            await session.execute(
                select(User).where(User.email == "binding-mismatch-target@example.com")
            )
        ).scalar_one()
        source = User(
            wallet_address=wallet_address,
            nonce=67890123,
            nonce_expires_at=nonce_expires,
            is_active=True,
        )
        session.add(source)
        await session.flush()
        source_id = source.id
        consent = TelegramInviteConsent(
            owner_id=source_id,
            destination_chat_id="-100987654",
            recipient_digest="c" * 64,
            proof_kind="telegram_bot_start",
            proof_digest="d" * 64,
            verified_at=datetime.now(UTC),
        )
        session.add(consent)
        await session.commit()
        test_app.state.settings.tginvite_consent_bot_id = "123456789"
        test_app.state.settings.tginvite_consent_chat_bindings = json.dumps(
            {"-100987654": source_id}
        )
        target_id = target.id

    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 67890123,
            "signature": signature,
        },
    )
    assert response.status_code == 409

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is not None
        target = await session.get(User, target_id)
        assert target is not None
        assert target.wallet_address is None
        consent = (
            await session.execute(
                select(TelegramInviteConsent).where(
                    TelegramInviteConsent.proof_digest == "d" * 64
                )
            )
        ).scalar_one()
        assert consent.owner_id == source_id


@pytest.mark.asyncio
async def test_wallet_link_nonce_is_single_use_across_retries(client, test_app):
    headers = await _register_and_login(client, "wallet-replay-target@example.com")
    signing_key = SigningKey(bytes([17]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(
        test_app, signing_key, 78901234
    )

    async with test_app.state.sessionmaker() as session:
        source = User(
            wallet_address=wallet_address,
            nonce=78901234,
            nonce_expires_at=nonce_expires,
            is_active=True,
        )
        session.add(source)
        await session.commit()
        source_id = source.id

    payload = {
        "wallet_address": wallet_address,
        "nonce": 78901234,
        "signature": signature,
    }
    first = await client.post("/api/v1/auth/link", headers=headers, json=payload)
    assert first.status_code == 200, first.text

    replay = await client.post("/api/v1/auth/link", headers=headers, json=payload)
    assert replay.status_code == 401

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is None
        target = (
            await session.execute(
                select(User).where(User.email == "wallet-replay-target@example.com")
            )
        ).scalar_one()
        assert target.wallet_address == wallet_address
        assert target.nonce is None
        assert target.nonce_expires_at is None


@pytest.mark.asyncio
async def test_merge_refuses_orphaning_future_telegram_webhooks(client, test_app):
    headers = await _register_and_login(client, "orphan-binding-target@example.com")
    signing_key = SigningKey(bytes([18]) * 32)
    wallet_address, nonce_expires, signature = _wallet_proof(
        test_app, signing_key, 89012345
    )

    async with test_app.state.sessionmaker() as session:
        source = User(
            wallet_address=wallet_address,
            nonce=89012345,
            nonce_expires_at=nonce_expires,
            is_active=True,
        )
        session.add(source)
        await session.commit()
        source_id = source.id

    test_app.state.settings.tginvite_consent_bot_id = "123456789"
    test_app.state.settings.tginvite_consent_chat_bindings = json.dumps(
        {"-100123456": source_id}
    )
    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={
            "wallet_address": wallet_address,
            "nonce": 89012345,
            "signature": signature,
        },
    )
    assert response.status_code == 409

    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, source_id) is not None
        target = (
            await session.execute(
                select(User).where(User.email == "orphan-binding-target@example.com")
            )
        ).scalar_one()
        assert target.wallet_address is None


@pytest.mark.asyncio
async def test_merge_blocks_pending_order_from_overwriting_target_credentials(client, test_app):
    headers = await _register_and_login(client, "pending-order-target@example.com")
    bot_token = "123456:test-token"
    test_app.state.settings.telegram_bot_token = bot_token
    telegram_id = 606060
    async with test_app.state.sessionmaker() as session:
        source = User(telegram_id=str(telegram_id), is_active=True)
        order = SubscriptionOrder(
            payload="sub:pending-merge-order",
            telegram_user_id=telegram_id,
            login="pending_order_login",
            currency="SOL",
            total_amount=100_000_000,
            access_days=30,
            recipient_wallet="11111111111111111111111111111111",
            payment_reference="pending-merge-reference",
            payment_url=(
                "solana:11111111111111111111111111111111"
                "?reference=pending-merge-reference"
            ),
            status="pending",
        )
        session.add_all([source, order])
        await session.commit()
        source_id = source.id

    init_data = _signed_telegram_init_data(
        bot_token,
        {"id": telegram_id, "username": "pending_order_user"},
    )
    response = await client.post(
        "/api/v1/auth/link",
        headers=headers,
        json={"init_data": init_data},
    )
    assert response.status_code == 409
    assert response.json()["detail"] == (
        "Account cannot be linked safely; resolve account data conflicts first"
    )

    async with test_app.state.sessionmaker() as session:
        source = await session.get(User, source_id)
        target = (
            await session.execute(
                select(User).where(User.email == "pending-order-target@example.com")
            )
        ).scalar_one()
        pending = await session.get(SubscriptionOrder, "sub:pending-merge-order")
        assert source is not None
        assert source.telegram_id == str(telegram_id)
        assert target.telegram_id is None
        assert target.email == "pending-order-target@example.com"
        assert pending is not None
        assert pending.status == "pending"
