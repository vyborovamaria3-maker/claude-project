from decimal import Decimal

from app.core.security import verify_password
from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_order_audit_event import SubscriptionOrderAuditEvent
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.user import User

from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from tests.conftest import TEST_SUBSCRIPTION_ADMIN_KEY, TEST_SUBSCRIPTION_INTERNAL_KEY

INTERNAL_HEADERS = {"X-API-Key": TEST_SUBSCRIPTION_INTERNAL_KEY}
RECIPIENT = "11111111111111111111111111111111"


def order_payload(char: str) -> str:
    return "sub:" + char * 64


def paid_order_body(
    *,
    payload: str,
    telegram_user_id: int,
    login: str,
    ref: str,
    currency: str = "SOL",
    total_amount: int = 250_000_000,
    username: str | None = None,
):
    return {
        "payload": payload,
        "telegram_user_id": telegram_user_id,
        "username": username,
        "login": login,
        "currency": currency,
        "total_amount": total_amount,
        "access_days": 30,
        "recipient_wallet": RECIPIENT,
        "payment_reference": ref,
        "payment_url": f"solana:{RECIPIENT}?reference={ref}",
    }


def demo_order_body(*, payload: str, telegram_user_id: int, login: str, days: int = 7):
    return {
        "payload": payload,
        "telegram_user_id": telegram_user_id,
        "username": "demo",
        "login": login,
        "currency": "DEMO",
        "total_amount": 0,
        "access_days": days,
        "recipient_wallet": None,
        "payment_reference": None,
        "payment_url": None,
    }


async def test_subscription_api_requires_internal_auth(client):
    response = await client.post(
        "/api/v1/subscriptions/orders",
        json=paid_order_body(
            payload=order_payload("a"),
            telegram_user_id=101,
            username="alice",
            login="alice_pro",
            ref="ref-a",
        ),
    )
    assert response.status_code == 403


async def test_subscription_settings_have_safe_defaults(client):
    response = await client.get(
        "/api/v1/subscriptions/settings",
        headers=INTERNAL_HEADERS,
    )
    assert response.status_code == 200
    data = response.json()
    assert Decimal(str(data["monthly_price_sol"])) == 0
    assert Decimal(str(data["monthly_price_usdt"])) == 0
    assert data["free_demo_enabled"] is False
    assert data["demo_days"] == 30
    assert data["solana_recipient_wallet"] == ""


async def test_solana_subscription_order_lifecycle_is_persistent_and_idempotent(client, test_app):
    payload = order_payload("b")
    password = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

    create_response = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=202,
            username="bob",
            login="bob_pro",
            ref="ref-b",
        ),
    )
    assert create_response.status_code == 201
    created = create_response.json()
    assert created["status"] == "pending"
    assert created["currency"] == "SOL"
    assert created["total_amount"] == 250_000_000
    assert created["access_days"] == 30
    assert created["payment_reference"] == "ref-b"
    assert created["password"] is None

    complete_response = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": password, "payment_signature": "signature-b"},
    )
    assert complete_response.status_code == 200
    completed = complete_response.json()
    assert completed["status"] == "paid"
    assert completed["password"] == password
    assert completed["payment_signature"] == "signature-b"
    assert completed["already_paid"] is False
    assert completed["subscription_expires_at"]

    duplicate_response = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "Z" * 32, "payment_signature": "signature-b"},
    )
    assert duplicate_response.status_code == 200
    duplicate = duplicate_response.json()
    assert duplicate["already_paid"] is True
    assert duplicate["password"] == password
    assert duplicate["subscription_expires_at"] == completed["subscription_expires_at"]

    conflicting_retry = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "Z" * 32, "payment_signature": "different-signature"},
    )
    assert conflicting_retry.status_code == 409
    assert "different payment signature" in conflicting_retry.json()["detail"].lower()

    async with test_app.state.sessionmaker() as session:
        order_result = await session.execute(
            select(SubscriptionOrder).where(SubscriptionOrder.payload == payload)
        )
        order = order_result.scalar_one()
        assert order.password_ciphertext
        assert order.password_ciphertext != password
        assert order.payment_signature == "signature-b"

        user_result = await session.execute(select(User).where(User.telegram_id == "202"))
        user = user_result.scalar_one()
        assert user.email == "bob_pro"
        assert user.hashed_password
        assert verify_password(password, user.hashed_password)


async def test_payment_signature_cannot_be_reused_for_another_order(client):
    first_payload = order_payload("m")
    second_payload = order_payload("n")
    first = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=first_payload,
            telegram_user_id=601,
            login="signature_owner",
            ref="ref-m",
        ),
    )
    second = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=second_payload,
            telegram_user_id=602,
            login="signature_other",
            ref="ref-n",
        ),
    )
    assert first.status_code == 201
    assert second.status_code == 201

    first_paid = await client.post(
        f"/api/v1/subscriptions/orders/{first_payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "M" * 32, "payment_signature": "one-chain-signature"},
    )
    assert first_paid.status_code == 200

    replay = await client.post(
        f"/api/v1/subscriptions/orders/{second_payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "N" * 32, "payment_signature": "one-chain-signature"},
    )
    assert replay.status_code == 409
    assert "already linked" in replay.json()["detail"].lower()

    still_pending = await client.get(
        f"/api/v1/subscriptions/orders/{second_payload}",
        headers=INTERNAL_HEADERS,
    )
    assert still_pending.status_code == 200
    assert still_pending.json()["status"] == "pending"



async def test_settled_signature_cannot_be_recorded_as_evidence_for_another_order(client):
    first_payload = order_payload("a")
    second_payload = order_payload("c")
    signature = "2" * 64

    for payload, telegram_user_id, login, reference in [
        (first_payload, 2601, "settled_owner", "ref-settled-owner"),
        (second_payload, 2602, "evidence_other", "ref-evidence-other"),
    ]:
        response = await client.post(
            "/api/v1/subscriptions/orders",
            headers=INTERNAL_HEADERS,
            json=paid_order_body(
                payload=payload,
                telegram_user_id=telegram_user_id,
                login=login,
                ref=reference,
            ),
        )
        assert response.status_code == 201

    settled = await client.post(
        f"/api/v1/subscriptions/orders/{first_payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "P" * 32, "payment_signature": signature},
    )
    assert settled.status_code == 200

    replay = await client.post(
        f"/api/v1/subscriptions/orders/{second_payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert replay.status_code == 409
    assert "settled for another order" in replay.json()["detail"].lower()


async def test_pending_order_expires_and_cannot_be_completed(client, test_app):
    from datetime import UTC, datetime, timedelta

    payload = order_payload("x")
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=880,
            login="expiry_login",
            ref="ref-expiry",
        ),
    )
    assert created.status_code == 201
    assert created.json()["expires_at"]

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        order.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()

    read = await client.get(
        f"/api/v1/subscriptions/orders/{payload}",
        headers=INTERNAL_HEADERS,
    )
    assert read.status_code == 200
    assert read.json()["status"] == "expired"

    complete = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "C" * 32, "payment_signature": "late-signature"},
    )
    assert complete.status_code == 409
    assert "not payable" in complete.json()["detail"].lower()


async def test_expired_order_payload_cannot_be_reopened(client, test_app):
    from datetime import UTC, datetime, timedelta

    payload = order_payload("w")
    body = paid_order_body(
        payload=payload,
        telegram_user_id=879,
        login="expired_payload_login",
        ref="ref-expired-payload",
    )
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=body,
    )
    assert created.status_code == 201

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        order.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()

    retry = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=body,
    )
    assert retry.status_code == 409
    assert "create a new checkout" in retry.json()["detail"].lower()


async def test_expired_pending_order_releases_login_reservation(client, test_app):
    from datetime import UTC, datetime, timedelta

    old_payload = order_payload("y")
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=old_payload,
            telegram_user_id=881,
            login="reusable_login",
            ref="ref-old",
        ),
    )
    assert created.status_code == 201

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, old_payload)
        order.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()

    replacement = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=order_payload("z"),
            telegram_user_id=882,
            login="reusable_login",
            ref="ref-new",
        ),
    )
    assert replacement.status_code == 201
    assert replacement.json()["status"] == "pending"
    assert replacement.json()["payload"] != old_payload

    async with test_app.state.sessionmaker() as session:
        old_order = await session.get(SubscriptionOrder, old_payload)
        assert old_order.status == "expired"


async def test_paid_order_requires_verified_signature(client):
    payload = order_payload("c")
    create = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=250,
            login="signature_test",
            ref="ref-c",
        ),
    )
    assert create.status_code == 201

    complete = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "A" * 32, "payment_signature": None},
    )
    assert complete.status_code == 409


async def test_payment_evidence_api_auth_idempotency_and_no_entitlement(client, test_app):
    payload = order_payload("v")
    login = "evidence_test"
    signature = "1" * 64

    async with test_app.state.sessionmaker() as session:
        session.add(User(
            email=login,
            telegram_id="251",
            is_active=True,
        ))
        await session.commit()

    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=251,
            login=login,
            ref="ref-evidence",
        ),
    )
    assert created.status_code == 201
    assert created.json()["status"] == "pending"

    evidence_url = f"/api/v1/subscriptions/orders/{payload}/payment-evidence"
    unauthorized = await client.post(
        evidence_url,
        json={"payment_signature": signature},
    )
    assert unauthorized.status_code == 403

    first = await client.post(
        evidence_url,
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert first.status_code == 200
    first_data = first.json()
    assert first_data["order_payload"] == payload
    assert first_data["payment_signature"] == signature
    assert first_data["order_status"] == "pending"
    assert first_data["settled"] is False

    retry = await client.post(
        evidence_url,
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert retry.status_code == 200
    assert retry.json()["observed_at"] == first_data["observed_at"]

    second_payload = order_payload("w")
    second_order = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=second_payload,
            telegram_user_id=254,
            login="evidence_replay",
            ref="ref-evidence-replay",
        ),
    )
    assert second_order.status_code == 201
    replay = await client.post(
        f"/api/v1/subscriptions/orders/{second_payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert replay.status_code == 409

    cross_order_settlement = await client.post(
        f"/api/v1/subscriptions/orders/{second_payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "R" * 32, "payment_signature": signature},
    )
    assert cross_order_settlement.status_code == 409
    assert "evidence for another order" in cross_order_settlement.json()["detail"].lower()

    second_order_state = await client.get(
        f"/api/v1/subscriptions/orders/{second_payload}",
        headers=INTERNAL_HEADERS,
    )
    assert second_order_state.status_code == 200
    assert second_order_state.json()["status"] == "pending"

    denied_list = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers=INTERNAL_HEADERS,
    )
    assert denied_list.status_code == 403

    admin_list = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
    )
    assert admin_list.status_code == 200
    matching = [
        item for item in admin_list.json()
        if item["order_payload"] == payload
        and item["payment_signature"] == signature
    ]
    assert len(matching) == 1
    assert matching[0]["settled"] is False

    filtered_by_order = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        params={"order_payload": payload},
    )
    assert filtered_by_order.status_code == 200
    assert len(filtered_by_order.json()) == 1
    assert filtered_by_order.json()[0]["order_payload"] == payload

    filtered_by_status = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        params={"order_status": "pending"},
    )
    assert filtered_by_status.status_code == 200
    assert all(item["order_status"] == "pending" for item in filtered_by_status.json())

    invalid_status = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        params={"order_status": "unknown"},
    )
    assert invalid_status.status_code == 422

    async with test_app.state.sessionmaker() as session:
        evidence_rows = (
            await session.scalars(
                select(SubscriptionPaymentEvidence).where(
                    SubscriptionPaymentEvidence.order_payload == payload,
                )
            )
        ).all()
        assert len(evidence_rows) == 1

        order = await session.get(SubscriptionOrder, payload)
        user = await session.scalar(select(User).where(User.telegram_id == "251"))
        assert order is not None
        assert order.status == "pending"
        assert order.payment_signature is None
        assert order.password_ciphertext is None
        assert user is not None
        assert user.hashed_password is None
        assert user.subscription_expires_at is None



async def test_paid_order_only_accepts_evidence_for_its_settled_signature(client):
    payload = order_payload("q")
    signature = "1" * 64
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=255,
            login="settled_evidence",
            ref="ref-settled-evidence",
        ),
    )
    assert created.status_code == 201

    completed = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "S" * 32, "payment_signature": signature},
    )
    assert completed.status_code == 200

    conflicting = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": "2" * 64},
    )
    assert conflicting.status_code == 409

    matching = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert matching.status_code == 200
    assert matching.json()["settled"] is True


async def test_admin_can_recover_expired_checkout_with_on_time_finalized_evidence(
    client, test_app
):
    from datetime import UTC, datetime, timedelta

    from tests.conftest import TEST_SUBSCRIPTION_ADMIN_KEY

    payload = order_payload("r")
    signature = "1" * 64
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=256,
            login="recover_order",
            ref="ref-recover-order",
        ),
    )
    assert created.status_code == 201

    audit_url = f"/api/v1/subscriptions/orders/{payload}/audit-events"
    assert (await client.get(audit_url)).status_code == 403
    assert (
        await client.get(audit_url, headers=INTERNAL_HEADERS)
    ).status_code == 403
    recovery_url = f"/api/v1/subscriptions/orders/{payload}/recover"
    legacy_pending_evidence = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert legacy_pending_evidence.status_code == 200
    pending_recovery = await client.post(
        recovery_url,
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        json={"payment_signature": signature},
    )
    assert pending_recovery.status_code == 409
    assert "only expired checkouts" in pending_recovery.json()["detail"].lower()
    assert (
        await client.get(
            audit_url,
            headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        )
    ).json() == []

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        assert order is not None
        order.status = "expired"
        order.expires_at = datetime.now(UTC) - timedelta(minutes=5)
        await session.commit()
        timely_block_time = int(order.expires_at.timestamp()) - 60

    unauthorized = await client.post(
        recovery_url,
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert unauthorized.status_code == 403

    missing_chain_position = await client.post(
        recovery_url,
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        json={"payment_signature": signature},
    )
    assert missing_chain_position.status_code == 409
    assert (
        await client.get(
            audit_url,
            headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        )
    ).json() == []

    evidence = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature, "block_time": timely_block_time, "slot": 987654},
    )
    assert evidence.status_code == 200
    assert evidence.json()["after_checkout_expiry"] is False

    recovered = await client.post(
        recovery_url,
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        json={"payment_signature": signature},
    )
    assert recovered.status_code == 200
    data = recovered.json()
    assert data["status"] == "paid"
    assert data["payment_signature"] == signature
    assert data["password"] and len(data["password"]) == 32
    assert data["already_paid"] is False
    assert data["subscription_expires_at"] is not None

    repeated = await client.post(
        recovery_url,
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        json={"payment_signature": signature},
    )
    assert repeated.status_code == 200
    assert repeated.json()["already_paid"] is True
    assert repeated.json()["password"] == data["password"]

    audit = await client.get(
        audit_url,
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
    )
    assert audit.status_code == 200
    assert len(audit.json()) == 1
    audit_event = audit.json()[0]
    assert audit_event["event_type"] == "admin_recovery_settled"
    assert audit_event["actor"] == "subscription_admin_api_key"
    assert audit_event["payment_signature"] == signature
    assert audit_event["block_time"] == timely_block_time
    assert audit_event["slot"] == 987654
    assert "password" not in audit_event

    missing_order_audit = await client.get(
        f"/api/v1/subscriptions/orders/{order_payload('x')}/audit-events",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
    )
    assert missing_order_audit.status_code == 404

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        user = await session.scalar(select(User).where(User.telegram_id == "256"))
        assert order is not None and order.status == "paid"
        assert order.payment_signature == signature
        audit_rows = (
            await session.scalars(
                select(SubscriptionOrderAuditEvent).where(
                    SubscriptionOrderAuditEvent.order_payload == payload
                )
            )
        ).all()
        assert len(audit_rows) == 1
        assert user is not None and user.is_active
        assert verify_password(data["password"], user.hashed_password)


async def test_late_payment_evidence_is_retained_for_expired_order_without_reopening(
    client, test_app
):
    from datetime import UTC, datetime, timedelta

    payload = order_payload("t")
    signature = "1" * 64
    block_time = int(datetime.now(UTC).timestamp())

    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=253,
            login="late_evidence",
            ref="ref-late-evidence",
        ),
    )
    assert created.status_code == 201

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        assert order is not None
        order.status = "expired"
        order.expires_at = datetime.now(UTC) - timedelta(minutes=5)
        await session.commit()

    response = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature, "block_time": block_time, "slot": 321},
    )
    assert response.status_code == 200
    assert response.json()["order_status"] == "expired"
    assert response.json()["settled"] is False
    assert response.json()["block_time"] == block_time
    assert response.json()["slot"] == 321
    assert response.json()["after_checkout_expiry"] is True

    ordinary_completion = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "L" * 32, "payment_signature": signature},
    )
    assert ordinary_completion.status_code == 409
    assert "not payable" in ordinary_completion.json()["detail"].lower()

    from tests.conftest import TEST_SUBSCRIPTION_ADMIN_KEY
    late_recovery = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/recover",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        json={"payment_signature": signature},
    )
    assert late_recovery.status_code == 409
    assert "after checkout expiry" in late_recovery.json()["detail"].lower()

    retry_evidence = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature, "block_time": block_time, "slot": 321},
    )
    assert retry_evidence.status_code == 200
    assert retry_evidence.json()["block_time"] == block_time

    conflicting_position = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature, "block_time": block_time + 1, "slot": 321},
    )
    assert conflicting_position.status_code == 409

    expired_queue = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        params={"order_status": "expired", "order_payload": payload},
    )
    assert expired_queue.status_code == 200
    assert len(expired_queue.json()) == 1
    assert expired_queue.json()[0]["payment_signature"] == signature
    assert expired_queue.json()[0]["block_time"] == block_time
    assert expired_queue.json()[0]["slot"] == 321

    pending_queue = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
        params={"order_status": "pending"},
    )
    assert pending_queue.status_code == 200
    assert all(item["order_status"] == "pending" for item in pending_queue.json())

    admin_list = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
    )
    assert admin_list.status_code == 200
    assert any(
        item["order_payload"] == payload
        and item["payment_signature"] == signature
        and item["settled"] is False
        for item in admin_list.json()
    )

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        user = await session.scalar(select(User).where(User.telegram_id == "253"))
        assert order is not None
        assert order.status == "expired"
        assert order.payment_signature is None
        assert order.password_ciphertext is None
        assert user is None


async def test_payment_evidence_requires_a_valid_base58_signature(client):
    payload = order_payload("u")
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=252,
            login="evidence_invalid",
            ref="ref-evidence-invalid",
        ),
    )
    assert created.status_code == 201

    response = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": "0" * 64},
    )
    assert response.status_code == 422

    incomplete_position = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/payment-evidence",
        headers=INTERNAL_HEADERS,
        json={"payment_signature": "1" * 64, "block_time": 1_797_000_000},
    )
    assert incomplete_position.status_code == 422


async def test_same_user_reuses_matching_pending_order(client):
    first_payload = order_payload("d")
    first = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=first_payload,
            telegram_user_id=301,
            username="first",
            login="retry_login",
            ref="ref-d",
        ),
    )
    assert first.status_code == 201

    retry = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=order_payload("e"),
            telegram_user_id=301,
            username="first",
            login="retry_login",
            ref="ref-e",
        ),
    )
    assert retry.status_code == 201
    assert retry.json()["payload"] == first_payload
    assert retry.json()["payment_reference"] == "ref-d"


async def test_same_user_can_switch_payment_method(client):
    first_payload = order_payload("f")
    first = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=first_payload,
            telegram_user_id=350,
            login="switch_login",
            ref="ref-f",
        ),
    )
    assert first.status_code == 201

    second_payload = order_payload("g")
    second = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=second_payload,
            telegram_user_id=350,
            login="switch_login",
            ref="ref-g",
            currency="USDT",
            total_amount=50_000_000,
        ),
    )
    assert second.status_code == 201
    assert second.json()["payload"] == second_payload
    assert second.json()["currency"] == "USDT"

    old = await client.get(
        f"/api/v1/subscriptions/orders/{first_payload}",
        headers=INTERNAL_HEADERS,
    )
    assert old.status_code == 200
    assert old.json()["status"] == "cancelled"


async def test_pending_order_reserves_login_for_other_telegram_users(client):
    first = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=order_payload("h"),
            telegram_user_id=401,
            username="first",
            login="reserved_login",
            ref="ref-h",
        ),
    )
    assert first.status_code == 201

    second = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=order_payload("i"),
            telegram_user_id=402,
            username="second",
            login="reserved_login",
            ref="ref-i",
        ),
    )
    assert second.status_code == 409


async def test_free_demo_is_one_time_and_needs_no_payment_signature(client):
    payload = order_payload("j")
    create = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=demo_order_body(
            payload=payload,
            telegram_user_id=501,
            login="demo_login",
            days=14,
        ),
    )
    assert create.status_code == 201
    assert create.json()["currency"] == "DEMO"
    assert create.json()["total_amount"] == 0
    assert create.json()["access_days"] == 14

    complete = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "B" * 32, "payment_signature": None},
    )
    assert complete.status_code == 200
    assert complete.json()["status"] == "paid"

    duplicate_demo = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=demo_order_body(
            payload=order_payload("k"),
            telegram_user_id=501,
            login="demo_login",
            days=14,
        ),
    )
    assert duplicate_demo.status_code == 409


async def test_disabled_telegram_account_cannot_start_subscription_checkout(client, test_app):
    async with test_app.state.sessionmaker() as session:
        session.add(
            User(
                telegram_id="8801",
                email="disabled_checkout",
                is_active=False,
            )
        )
        await session.commit()

    response = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=order_payload("l"),
            telegram_user_id=8801,
            login="disabled_checkout",
            ref="ref-disabled-checkout",
        ),
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "This account is disabled"


async def test_pending_order_cannot_reactivate_account_disabled_before_payment_completion(
    client, test_app
):
    payload = order_payload("m")
    create = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=8802,
            login="disabled_after_checkout",
            ref="ref-disabled-after-checkout",
        ),
    )
    assert create.status_code == 201

    async with test_app.state.sessionmaker() as session:
        session.add(
            User(
                telegram_id="8802",
                email="disabled_after_checkout",
                is_active=False,
            )
        )
        await session.commit()

    complete = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "C" * 32, "payment_signature": "signature-disabled"},
    )
    assert complete.status_code == 409
    assert complete.json()["detail"] == "This account is disabled"

    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        user = (
            await session.execute(
                select(User).where(User.telegram_id == "8802")
            )
        ).scalar_one()
        assert order.status == "pending"
        assert user.is_active is False
        assert user.hashed_password is None
        assert user.subscription_expires_at is None


async def test_paid_order_replay_does_not_disclose_password_for_disabled_account(
    client, test_app
):
    payload = order_payload("n")
    password = "D" * 32
    create = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=8803,
            login="disable_after_paid",
            ref="ref-disable-after-paid",
        ),
    )
    assert create.status_code == 201

    complete = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": password, "payment_signature": "signature-disable-after-paid"},
    )
    assert complete.status_code == 200

    async with test_app.state.sessionmaker() as session:
        user = (
            await session.execute(
                select(User).where(User.telegram_id == "8803")
            )
        ).scalar_one()
        user.is_active = False
        await session.commit()

    replay = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "E" * 32, "payment_signature": "signature-disable-after-paid"},
    )
    assert replay.status_code == 409
    assert replay.json()["detail"] == "Paid subscription belongs to a disabled or missing account"

    read = await client.get(
        f"/api/v1/subscriptions/orders/{payload}",
        headers=INTERNAL_HEADERS,
    )
    assert read.status_code == 409

    retry_create = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=8803,
            login="disable_after_paid",
            ref="ref-disable-after-paid",
        ),
    )
    assert retry_create.status_code == 409


def test_subscription_expiry_migration_preserves_legacy_writes():
    from datetime import UTC, datetime, timedelta
    from importlib.util import module_from_spec, spec_from_file_location
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect, text

    def load_revision(name: str):
        path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / f"{name}.py"
        spec = spec_from_file_location(name, path)
        assert spec is not None and spec.loader is not None
        module = module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    initial = load_revision("0008_subscription_orders")
    expiry = load_revision("0030_subscription_order_expiry")
    engine = create_engine("sqlite://")
    try:
        with engine.begin() as connection:
            # Import migrations from the repository rather than the Alembic package.
            with Operations.context(MigrationContext.configure(connection)):
                initial.upgrade()
                connection.execute(text(
                    "INSERT INTO subscription_orders "
                    "(payload, telegram_user_id, login, currency, total_amount, "
                    "status, created_at) "
                    "VALUES ('old', 1, 'old_login', 'SOL', 1, 'paid', '2026-01-01 10:00:00')"
                ))
                expiry.upgrade()
                old = connection.execute(text(
                    "SELECT status, expires_at FROM subscription_orders WHERE payload='old'"
                )).one()
                assert old.status == "paid"
                assert datetime.fromisoformat(old.expires_at) == datetime(2026, 1, 1, 10, 30)
                # Simulate an old binary inserting without the expires_at column.
                before = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
                connection.execute(text(
                    "INSERT INTO subscription_orders "
                    "(payload, telegram_user_id, login, currency, total_amount) "
                    "VALUES ('legacy', 2, 'legacy_login', 'SOL', 1)"
                ))
                actual = connection.execute(text(
                    "SELECT expires_at FROM subscription_orders WHERE payload='legacy'"
                )).scalar_one()
                after = datetime.now(UTC).replace(tzinfo=None)
                assert before + timedelta(minutes=30) <= datetime.fromisoformat(actual)
                assert datetime.fromisoformat(actual) <= after + timedelta(minutes=30)
                names = {index["name"] for index in inspect(connection).get_indexes(
                    "subscription_orders"
                )}
                assert "ix_subscription_orders_status_expires_at" in names
                assert "uq_subscription_orders_pending_login" in names
                expiry.downgrade()
                columns = {column["name"] for column in inspect(connection).get_columns(
                    "subscription_orders"
                )}
                assert "expires_at" not in columns
                count = connection.execute(text("SELECT COUNT(*) FROM subscription_orders"))
                assert count.scalar() == 2
    finally:
        engine.dispose()


async def test_abandoned_demo_can_retry_but_paid_demo_cannot(client, test_app):
    from datetime import UTC, datetime, timedelta

    first = order_payload("1")
    second = order_payload("2")
    third = order_payload("3")
    login = "demo_retry"
    user_id = 99101

    async def create(payload):
        return await client.post(
            "/api/v1/subscriptions/orders",
            headers=INTERNAL_HEADERS,
            json=demo_order_body(payload=payload, telegram_user_id=user_id, login=login),
        )

    assert (await create(first)).status_code == 201
    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, first)
        order.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()

    replacement = await create(second)
    assert replacement.status_code == 201
    assert replacement.json()["payload"] == second
    assert (await create(third)).json()["payload"] == second

    abandoned = await client.post(
        f"/api/v1/subscriptions/orders/{first}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "F" * 32, "payment_signature": None},
    )
    assert abandoned.status_code == 409

    paid = await client.post(
        f"/api/v1/subscriptions/orders/{second}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "G" * 32, "payment_signature": None},
    )
    assert paid.status_code == 200
    assert (await create(third)).status_code == 409
    async with test_app.state.sessionmaker() as session:
        assert (await session.get(SubscriptionOrder, first)).status == "expired"
        assert (await session.get(SubscriptionOrder, second)).status == "paid"


async def test_payment_evidence_is_durable_scoped_and_does_not_activate(client, test_app):
    from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
    from tests.conftest import TEST_SUBSCRIPTION_ADMIN_KEY

    payload = order_payload("4")
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload, telegram_user_id=99104, login="evidence_user", ref="ref-evidence",
        ),
    )
    assert created.status_code == 201
    path = f"/api/v1/subscriptions/orders/{payload}/payment-evidence"
    signature = "5" * 88
    body = {"payment_signature": signature}
    assert (await client.post(path, json=body)).status_code == 403
    first = await client.post(path, headers=INTERNAL_HEADERS, json=body)
    second = await client.post(path, headers=INTERNAL_HEADERS, json=body)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert first.json()["settled"] is False
    assert (await client.get(
        "/api/v1/subscriptions/payment-evidence", headers=INTERNAL_HEADERS,
    )).status_code == 403
    admin_headers = {"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY}
    review = await client.get("/api/v1/subscriptions/payment-evidence", headers=admin_headers)
    assert review.status_code == 200
    assert len(review.json()) == 1
    assert review.json()[0]["payment_signature"] == signature
    assert "password" not in review.json()[0]
    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        assert order.status == "pending"
        assert order.payment_signature is None
        rows = (await session.execute(select(SubscriptionPaymentEvidence))).scalars().all()
        assert len(rows) == 1
        users = (await session.execute(
            select(User).where(User.telegram_id == "99104")
        )).scalars().all()
        assert not users
    completed = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "H" * 32, "payment_signature": signature},
    )
    assert completed.status_code == 200
    assert (await client.get(
        "/api/v1/subscriptions/payment-evidence", headers=admin_headers,
    )).json() == []


async def test_closed_checkout_evidence_does_not_reopen_order(client, test_app):
    from datetime import UTC, datetime, timedelta

    from tests.conftest import TEST_SUBSCRIPTION_ADMIN_KEY

    payload = order_payload("6")
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload, telegram_user_id=99106, login="closed_evidence", ref="closed-ref",
        ),
    )
    assert created.status_code == 201
    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        order.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()
    closed = await client.get(f"/api/v1/subscriptions/orders/{payload}", headers=INTERNAL_HEADERS)
    assert closed.json()["status"] == "expired"
    path = f"/api/v1/subscriptions/orders/{payload}/payment-evidence"
    signature = "7" * 88
    admin_headers = {"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY}
    assert (await client.post(
        path, headers=admin_headers, json={"payment_signature": signature},
    )).status_code == 403
    assert (await client.post(
        path, headers=INTERNAL_HEADERS, json={"payment_signature": "invalid"},
    )).status_code == 422
    observed = await client.post(
        path, headers=INTERNAL_HEADERS, json={"payment_signature": signature},
    )
    assert observed.status_code == 200
    assert observed.json()["order_status"] == "expired"
    assert observed.json()["settled"] is False
    rejected = await client.post(
        f"/api/v1/subscriptions/orders/{payload}/complete",
        headers=INTERNAL_HEADERS,
        json={"password": "J" * 32, "payment_signature": signature},
    )
    assert rejected.status_code == 409
    review = await client.get("/api/v1/subscriptions/payment-evidence", headers=admin_headers)
    assert review.status_code == 200
    assert review.json()[0]["order_payload"] == payload
    async with test_app.state.sessionmaker() as session:
        order = await session.get(SubscriptionOrder, payload)
        assert order.status == "expired"
        assert order.payment_signature is None
        assert (await session.execute(
            select(User).where(User.telegram_id == "99106")
        )).scalar_one_or_none() is None


async def test_failed_replacement_preserves_previous_pending_checkout(client, test_app):
    old = order_payload("8")
    other = order_payload("9")
    replacement = order_payload("0")
    path = "/api/v1/subscriptions/orders"

    async def create(payload, user_id, login, ref, currency="SOL"):
        return await client.post(
            path, headers=INTERNAL_HEADERS,
            json=paid_order_body(
                payload=payload, telegram_user_id=user_id, login=login,
                ref=ref, currency=currency,
            ),
        )

    assert (await create(old, 99108, "atomic_old", "atomic-old-ref")).status_code == 201
    assert (await create(other, 99109, "atomic_other", "atomic-other-ref")).status_code == 201
    # Force an insert conflict after the existing checkout has been conditionally
    # cancelled. The cancellation must roll back with the replacement.
    failed = await create(replacement, 99108, "atomic_old", "atomic-other-ref", "USDT")
    assert failed.status_code == 409
    async with test_app.state.sessionmaker() as session:
        assert (await session.get(SubscriptionOrder, old)).status == "pending"
        assert await session.get(SubscriptionOrder, replacement) is None


async def test_checkout_creation_locks_order_before_user_to_match_completion(monkeypatch):
    """Keep checkout creation on the same order -> user lock order as payment completion."""
    from app.schemas.subscription import SubscriptionOrderCreate
    from app.services import subscriptions

    statements = []

    class Result:
        def scalar_one_or_none(self):
            return None

    class RecordingSession:
        def __init__(self):
            self.added = None

        async def execute(self, statement):
            statements.append(str(statement.compile(dialect=postgresql.dialect())))
            return Result()

        def add(self, value):
            self.added = value

        async def commit(self):
            return None

        async def refresh(self, value):
            return None

    async def no_expiry(session):
        return 0

    async def no_login_owner(session, login):
        return None

    monkeypatch.setattr(subscriptions, "_expire_pending_orders", no_expiry)
    monkeypatch.setattr(subscriptions, "_login_owner", no_login_owner)

    payload = SubscriptionOrderCreate(
        payload=order_payload("L"),
        telegram_user_id=99112,
        username="lock-order",
        login="lock_order",
        currency="SOL",
        total_amount=250_000_000,
        access_days=30,
        recipient_wallet=RECIPIENT,
        payment_reference="lock-order-ref",
        payment_url=f"solana:{RECIPIENT}?reference=lock-order-ref",
    )
    session = RecordingSession()
    await subscriptions.create_subscription_order(session, payload)

    order_locks = [
        index for index, sql in enumerate(statements)
        if "FROM subscription_orders" in sql and "FOR UPDATE" in sql
    ]
    user_locks = [
        index for index, sql in enumerate(statements)
        if "FROM users" in sql and "FOR UPDATE" in sql
    ]
    pending_login_locks = [
        index for index, sql in enumerate(statements)
        if "FROM subscription_orders" in sql and "login =" in sql and "FOR UPDATE" in sql
    ]
    assert order_locks and user_locks
    assert len(pending_login_locks) == 2
    assert pending_login_locks[0] < user_locks[0] < pending_login_locks[1]
    assert session.added is not None


async def test_payment_evidence_is_idempotent_and_does_not_grant_access(client):
    payload = order_payload("q")
    created = await client.post(
        "/api/v1/subscriptions/orders",
        headers=INTERNAL_HEADERS,
        json=paid_order_body(
            payload=payload,
            telegram_user_id=9901,
            login="evidence_review",
            ref="ref-evidence-review",
        ),
    )
    assert created.status_code == 201

    signature = "1" * 64
    evidence_url = f"/api/v1/subscriptions/orders/{payload}/payment-evidence"
    first = await client.post(
        evidence_url,
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert first.status_code == 200
    assert first.json()["order_payload"] == payload
    assert first.json()["payment_signature"] == signature
    assert first.json()["order_status"] == "pending"
    assert first.json()["settled"] is False

    duplicate = await client.post(
        evidence_url,
        headers=INTERNAL_HEADERS,
        json={"payment_signature": signature},
    )
    assert duplicate.status_code == 200
    assert duplicate.json()["observed_at"] == first.json()["observed_at"]

    order = await client.get(
        f"/api/v1/subscriptions/orders/{payload}",
        headers=INTERNAL_HEADERS,
    )
    assert order.status_code == 200
    assert order.json()["status"] == "pending"
    assert order.json()["password"] is None
    assert order.json()["payment_signature"] is None

    denied = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers=INTERNAL_HEADERS,
    )
    assert denied.status_code == 403

    review = await client.get(
        "/api/v1/subscriptions/payment-evidence",
        headers={"X-API-Key": TEST_SUBSCRIPTION_ADMIN_KEY},
    )
    assert review.status_code == 200
    assert len(review.json()) == 1
    assert review.json()[0]["order_payload"] == payload
    assert review.json()[0]["settled"] is False
