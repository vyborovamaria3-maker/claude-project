from __future__ import annotations

import asyncio
import os
from uuid import uuid4

import pytest

from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_order_audit_event import SubscriptionOrderAuditEvent
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.user import User
from app.schemas.subscription import SubscriptionOrderComplete, SubscriptionOrderCreate
from app.services.subscriptions import (
    SubscriptionConflictError,
    complete_subscription_order,
    create_subscription_order,
    record_subscription_payment_evidence,
)

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

RECIPIENT = "11111111111111111111111111111111"
CI_POSTGRES_URL = (
    "postgresql+asyncpg://potapoff:ci-postgres-password@127.0.0.1:55433/potapoff_ci"
)


def _disposable_ci_database_url() -> str:
    """Never let a concurrency rehearsal mutate a developer or production database."""
    database_url = os.getenv("DATABASE_URL", "")
    if (
        os.getenv("GITHUB_ACTIONS") != "true"
        or os.getenv("ENVIRONMENT") != "test"
        or database_url != CI_POSTGRES_URL
    ):
        pytest.skip("requires the exact disposable PostgreSQL fixture from predeploy CI")
    return database_url


@pytest.mark.asyncio
async def test_concurrent_postgres_checkout_retries_reuse_one_pending_order():
    """Exercise the real order -> user row-lock sequence with concurrent PostgreSQL sessions."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=5, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    login = f"pg{suffix[:20]}"
    telegram_user_id = int(suffix[:12], 16) + 1
    original_payload = f"sub:{suffix}"

    original = SubscriptionOrderCreate(
        payload=original_payload,
        telegram_user_id=telegram_user_id,
        username="postgres-concurrency",
        login=login,
        currency="SOL",
        total_amount=250_000_000,
        access_days=30,
        recipient_wallet=RECIPIENT,
        payment_reference=f"pgref-{suffix[:24]}-0",
        payment_url=f"solana:{RECIPIENT}?reference=pgref-{suffix[:24]}-0",
    )

    try:
        async with sessions() as session:
            session.add(
                User(
                    email=login,
                    telegram_id=str(telegram_user_id),
                    is_active=True,
                )
            )
            await session.commit()

        async with sessions() as session:
            created = await create_subscription_order(session, original)
            assert created.payload == original_payload

        async def retry_checkout(attempt: int) -> str:
            reference = f"pgref-{suffix[:24]}-{attempt}"
            retry = original.model_copy(
                update={
                    "payload": f"sub:{uuid4().hex}",
                    "payment_reference": reference,
                    "payment_url": f"solana:{RECIPIENT}?reference={reference}",
                }
            )
            async with sessions() as session:
                order = await create_subscription_order(session, retry)
                return order.payload

        returned_payloads = await asyncio.wait_for(
            asyncio.gather(retry_checkout(1), retry_checkout(2)),
            timeout=20,
        )
        assert returned_payloads == [original_payload, original_payload]

        async with sessions() as session:
            pending = await session.scalars(
                select(SubscriptionOrder)
                .where(SubscriptionOrder.login == login)
                .where(SubscriptionOrder.status == "pending")
            )
            pending_orders = pending.all()
            assert [order.payload for order in pending_orders] == [original_payload]
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionOrder).where(SubscriptionOrder.login == login)
            )
            await session.execute(delete(User).where(User.email == login))
            await session.commit()
        await engine.dispose()


@pytest.mark.asyncio
async def test_postgres_payment_completion_races_checkout_replacement_without_deadlock():
    """Payment completion and checkout replacement must serialize on order -> user locks."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=5, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    login = f"pg{suffix[:20]}"
    telegram_user_id = int(suffix[:12], 16) + 1
    original_payload = f"sub:{suffix}"
    replacement_payload = f"sub:{uuid4().hex}"
    signature = f"pg-concurrency-signature-{suffix}"

    original = SubscriptionOrderCreate(
        payload=original_payload,
        telegram_user_id=telegram_user_id,
        username="postgres-race",
        login=login,
        currency="SOL",
        total_amount=250_000_000,
        access_days=30,
        recipient_wallet=RECIPIENT,
        payment_reference=f"pgrace-{suffix[:24]}-0",
        payment_url=f"solana:{RECIPIENT}?reference=pgrace-{suffix[:24]}-0",
    )
    replacement = original.model_copy(
        update={
            "payload": replacement_payload,
            "currency": "USDT",
            "total_amount": 50_000_000,
            "payment_reference": f"pgrace-{suffix[:24]}-1",
            "payment_url": f"solana:{RECIPIENT}?reference=pgrace-{suffix[:24]}-1",
        }
    )

    try:
        async with sessions() as session:
            session.add(
                User(
                    email=login,
                    telegram_id=str(telegram_user_id),
                    is_active=True,
                )
            )
            await session.commit()

        async with sessions() as session:
            created = await create_subscription_order(session, original)
            assert created.payload == original_payload

        async def complete_payment() -> str:
            async with sessions() as session:
                try:
                    order, _, _, _ = await complete_subscription_order(
                        session,
                        original_payload,
                        SubscriptionOrderComplete(
                            password="A" * 32,
                            payment_signature=signature,
                        ),
                        encryption_key=f"pg-test-key-{suffix}",
                    )
                    return order.status
                except SubscriptionConflictError:
                    return "rejected"

        async def replace_checkout() -> str:
            async with sessions() as session:
                order = await create_subscription_order(session, replacement)
                return order.payload

        completion_result, replacement_result = await asyncio.wait_for(
            asyncio.gather(complete_payment(), replace_checkout()),
            timeout=20,
        )
        assert replacement_result == replacement_payload
        assert completion_result in {"paid", "rejected"}

        async with sessions() as session:
            old_order = await session.get(SubscriptionOrder, original_payload)
            new_order = await session.get(SubscriptionOrder, replacement_payload)
            assert old_order is not None and old_order.status in {"paid", "cancelled"}
            assert new_order is not None and new_order.status == "pending"
            if old_order.status == "paid":
                assert completion_result == "paid"
                assert old_order.payment_signature == signature
            else:
                assert completion_result == "rejected"
                assert old_order.payment_signature is None
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionOrder).where(SubscriptionOrder.login == login)
            )
            await session.execute(delete(User).where(User.email == login))
            await session.commit()
        await engine.dispose()



@pytest.mark.asyncio
async def test_postgres_two_paid_orders_for_one_user_stack_entitlements_once():
    """Different checkout rows must serialize on the user row without losing extensions."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=5, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    login = f"pg{suffix[:20]}"
    telegram_user_id = int(suffix[:12], 16) + 1
    first_payload = f"sub:{uuid4().hex}"
    second_payload = f"sub:{uuid4().hex}"
    first_signature = f"pg-renewal-first-{suffix}"
    second_signature = f"pg-renewal-second-{suffix}"

    def order_input(payload: str, reference_suffix: str) -> SubscriptionOrderCreate:
        reference = f"pgrenew-{suffix[:20]}-{reference_suffix}"
        return SubscriptionOrderCreate(
            payload=payload,
            telegram_user_id=telegram_user_id,
            username="postgres-renewal",
            login=login,
            currency="SOL",
            total_amount=250_000_000,
            access_days=30,
            recipient_wallet=RECIPIENT,
            payment_reference=reference,
            payment_url=f"solana:{RECIPIENT}?reference={reference}",
        )

    async def settle(payload: str, signature: str) -> str:
        async with sessions() as session:
            order, _, expires_at, already_paid = await complete_subscription_order(
                session,
                payload,
                SubscriptionOrderComplete(
                    password="R" * 32,
                    payment_signature=signature,
                ),
                encryption_key=f"pg-renewal-key-{suffix}",
            )
            assert order.status == "paid"
            assert already_paid is False
            return expires_at.isoformat()

    try:
        async with sessions() as session:
            session.add(User(
                email=login,
                telegram_id=str(telegram_user_id),
                is_active=True,
            ))
            await session.commit()

        async with sessions() as session:
            await create_subscription_order(session, order_input(first_payload, "first"))
        first_expiry = await settle(first_payload, first_signature)

        async with sessions() as session:
            await create_subscription_order(session, order_input(second_payload, "second"))

        # Two independent order locks contend on the same user row. The first
        # payment's idempotent retry must not extend the entitlement a second time.
        async def retry_first() -> str:
            async with sessions() as session:
                order, _, expiry, already_paid = await complete_subscription_order(
                    session,
                    first_payload,
                    SubscriptionOrderComplete(
                        password="X" * 32,
                        payment_signature=first_signature,
                    ),
                    encryption_key=f"pg-renewal-key-{suffix}",
                )
                assert order.status == "paid"
                assert already_paid is True
                return expiry.isoformat()

        results = await asyncio.wait_for(
            asyncio.gather(
                retry_first(),
                settle(second_payload, second_signature),
            ),
            timeout=20,
        )
        from datetime import datetime, timedelta

        # The idempotent retry may observe the entitlement before or after the
        # second settlement, but it must never add another 30-day grant.
        assert results[1] == (
            datetime.fromisoformat(first_expiry) + timedelta(days=30)
        ).isoformat()

        async with sessions() as session:
            user = await session.scalar(select(User).where(User.email == login))
            first = await session.get(SubscriptionOrder, first_payload)
            second = await session.get(SubscriptionOrder, second_payload)
            assert user is not None and user.subscription_expires_at is not None
            assert first is not None and first.status == "paid"
            assert second is not None and second.status == "paid"
            assert user.subscription_expires_at == (
                datetime.fromisoformat(first_expiry) + timedelta(days=30)
            )
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionOrder).where(SubscriptionOrder.login == login)
            )
            await session.execute(delete(User).where(User.email == login))
            await session.commit()
        await engine.dispose()



@pytest.mark.asyncio
async def test_postgres_concurrent_renewals_for_one_telegram_user_do_not_lose_days():
    """Two distinct paid checkouts for one Telegram user must both extend access."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=6, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    telegram_user_id = int(suffix[:12], 16) + 1
    logins = [f"pg{suffix[:18]}a", f"pg{suffix[:18]}b"]
    payloads = [f"sub:{uuid4().hex}", f"sub:{uuid4().hex}"]
    signatures = [f"pg-renewal-race-a-{suffix}", f"pg-renewal-race-b-{suffix}"]

    orders = [
        SubscriptionOrderCreate(
            payload=payloads[index],
            telegram_user_id=telegram_user_id,
            username="postgres-renewal-race",
            login=logins[index],
            currency="SOL",
            total_amount=250_000_000,
            access_days=30,
            recipient_wallet=RECIPIENT,
            payment_reference=f"pgrace-renew-{suffix[:18]}-{index}",
            payment_url=(
                f"solana:{RECIPIENT}?reference=pgrace-renew-{suffix[:18]}-{index}"
            ),
        )
        for index in range(2)
    ]

    try:
        async with sessions() as session:
            session.add(User(
                email=logins[0],
                telegram_id=str(telegram_user_id),
                is_active=True,
            ))
            await session.commit()

        for checkout in orders:
            async with sessions() as session:
                created = await create_subscription_order(session, checkout)
                assert created.status == "pending"

        async def settle(index: int) -> str:
            async with sessions() as session:
                order, _, expiry, already_paid = await complete_subscription_order(
                    session,
                    payloads[index],
                    SubscriptionOrderComplete(
                        password="T" * 32,
                        payment_signature=signatures[index],
                    ),
                    encryption_key=f"pg-renewal-race-key-{suffix}",
                )
                assert order.status == "paid"
                assert already_paid is False
                return expiry.isoformat()

        expiries = await asyncio.wait_for(
            asyncio.gather(settle(0), settle(1)),
            timeout=20,
        )
        from datetime import UTC, datetime, timedelta

        observed_expiries = [datetime.fromisoformat(value) for value in expiries]
        assert abs(
            (max(observed_expiries) - min(observed_expiries)).total_seconds()
            - timedelta(days=30).total_seconds()
        ) < 5

        async with sessions() as session:
            user = await session.scalar(
                select(User).where(User.telegram_id == str(telegram_user_id))
            )
            persisted = (
                await session.scalars(
                    select(SubscriptionOrder).where(
                        SubscriptionOrder.payload.in_(payloads)
                    )
                )
            ).all()
            assert user is not None and user.subscription_expires_at is not None
            assert len(persisted) == 2
            assert all(order.status == "paid" for order in persisted)
            # Both 30-day grants are applied to the same locked account row.
            assert user.subscription_expires_at > datetime.now(UTC) + timedelta(days=59)
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionOrder).where(
                    SubscriptionOrder.payload.in_(payloads)
                )
            )
            await session.execute(
                delete(User).where(User.telegram_id == str(telegram_user_id))
            )
            await session.commit()
        await engine.dispose()


@pytest.mark.asyncio
async def test_postgres_concurrent_payment_evidence_is_idempotent():
    """Concurrent verifier retries must converge on one durable evidence row."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=5, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    login = f"pg{suffix[:20]}"
    telegram_user_id = int(suffix[:12], 16) + 1
    payload = f"sub:{suffix}"
    signature = "1" * 64

    order_input = SubscriptionOrderCreate(
        payload=payload,
        telegram_user_id=telegram_user_id,
        username="postgres-evidence-race",
        login=login,
        currency="SOL",
        total_amount=250_000_000,
        access_days=30,
        recipient_wallet=RECIPIENT,
        payment_reference=f"pgevidence-{suffix[:20]}",
        payment_url=f"solana:{RECIPIENT}?reference=pgevidence-{suffix[:20]}",
    )

    try:
        async with sessions() as session:
            session.add(User(
                email=login,
                telegram_id=str(telegram_user_id),
                is_active=True,
            ))
            await session.commit()

        async with sessions() as session:
            created = await create_subscription_order(session, order_input)
            assert created.status == "pending"

        async def record() -> tuple[str, str]:
            async with sessions() as session:
                evidence, order = await record_subscription_payment_evidence(
                    session, payload, signature,
                )
                return evidence.observed_at.isoformat(), order.status

        results = await asyncio.wait_for(
            asyncio.gather(record(), record()),
            timeout=20,
        )
        assert results[0] == results[1]
        assert results[0][1] == "pending"

        async with sessions() as session:
            evidence_rows = (
                await session.scalars(
                    select(SubscriptionPaymentEvidence).where(
                        SubscriptionPaymentEvidence.order_payload == payload,
                    )
                )
            ).all()
            assert len(evidence_rows) == 1
            order = await session.get(SubscriptionOrder, payload)
            user = await session.scalar(select(User).where(User.email == login))
            assert order is not None and order.status == "pending"
            assert order.payment_signature is None
            assert order.password_ciphertext is None
            assert user is not None
            assert user.hashed_password is None
            assert user.subscription_expires_at is None
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionPaymentEvidence).where(
                    SubscriptionPaymentEvidence.order_payload == payload
                )
            )
            await session.execute(
                delete(SubscriptionOrderAuditEvent).where(
                    SubscriptionOrderAuditEvent.order_payload == payload
                )
            )
            await session.execute(
                delete(SubscriptionOrderAuditEvent).where(
                    SubscriptionOrderAuditEvent.order_payload == payload
                )
            )
            await session.execute(
                delete(SubscriptionOrder).where(SubscriptionOrder.payload == payload)
            )
            await session.execute(delete(User).where(User.email == login))
            await session.commit()
        await engine.dispose()



@pytest.mark.asyncio
async def test_postgres_evidence_and_settlement_cannot_claim_signature_cross_table():
    """A signature cannot be accepted concurrently as evidence and another order's payment."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=6, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    logins = [f"pg{suffix[:18]}a", f"pg{suffix[:18]}b"]
    telegram_ids = [int(suffix[:12], 16) + 1, int(suffix[12:24], 16) + 1]
    payloads = [f"sub:{uuid4().hex}", f"sub:{uuid4().hex}"]
    signature = f"pg-cross-table-signature-{suffix}"

    orders = [
        SubscriptionOrderCreate(
            payload=payloads[index],
            telegram_user_id=telegram_ids[index],
            username=f"postgres-cross-table-{index}",
            login=logins[index],
            currency="SOL",
            total_amount=250_000_000,
            access_days=30,
            recipient_wallet=RECIPIENT,
            payment_reference=f"pgcross-{suffix[:20]}-{index}",
            payment_url=f"solana:{RECIPIENT}?reference=pgcross-{suffix[:20]}-{index}",
        )
        for index in range(2)
    ]

    try:
        async with sessions() as session:
            session.add_all([
                User(email=logins[index], telegram_id=str(telegram_ids[index]), is_active=True)
                for index in range(2)
            ])
            await session.commit()

        for checkout in orders:
            async with sessions() as session:
                created = await create_subscription_order(session, checkout)
                assert created.status == "pending"

        async def record_evidence() -> str:
            async with sessions() as session:
                try:
                    await record_subscription_payment_evidence(
                        session, payloads[0], signature,
                    )
                    return "evidence"
                except SubscriptionConflictError:
                    return "rejected"

        async def settle_other_order() -> str:
            async with sessions() as session:
                try:
                    await complete_subscription_order(
                        session,
                        payloads[1],
                        SubscriptionOrderComplete(
                            password="C" * 32,
                            payment_signature=signature,
                        ),
                        encryption_key=f"pg-cross-table-key-{suffix}",
                    )
                    return "settled"
                except SubscriptionConflictError:
                    return "rejected"

        outcomes = await asyncio.wait_for(
            asyncio.gather(record_evidence(), settle_other_order()),
            timeout=20,
        )
        assert set(outcomes) in (
            {"rejected", "evidence"},
            {"rejected", "settled"},
        )

        async with sessions() as session:
            evidence_rows = (
                await session.scalars(
                    select(SubscriptionPaymentEvidence).where(
                        SubscriptionPaymentEvidence.payment_signature == signature
                    )
                )
            ).all()
            persisted_orders = (
                await session.scalars(
                    select(SubscriptionOrder).where(
                        SubscriptionOrder.payload.in_(payloads)
                    )
                )
            ).all()
            paid = [order for order in persisted_orders if order.status == "paid"]
            assert len(evidence_rows) + len(paid) == 1
            if evidence_rows:
                assert evidence_rows[0].order_payload == payloads[0]
                assert not paid
            else:
                assert len(paid) == 1
                assert paid[0].payload == payloads[1]
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionPaymentEvidence).where(
                    SubscriptionPaymentEvidence.order_payload.in_(payloads)
                )
            )
            await session.execute(
                delete(SubscriptionOrder).where(
                    SubscriptionOrder.payload.in_(payloads)
                )
            )
            await session.execute(delete(User).where(User.email.in_(logins)))
            await session.commit()
        await engine.dispose()


@pytest.mark.asyncio
async def test_postgres_concurrent_orders_cannot_claim_the_same_payment_signature():
    """The unique payment-signature constraint must arbitrate simultaneous settlements."""
    database_url = _disposable_ci_database_url()

    engine = create_async_engine(database_url, pool_size=6, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    logins = [f"pg{suffix[:18]}a", f"pg{suffix[:18]}b"]
    telegram_ids = [int(suffix[:12], 16) + 1, int(suffix[12:24], 16) + 1]
    payloads = [f"sub:{uuid4().hex}", f"sub:{uuid4().hex}"]
    shared_signature = f"pg-shared-signature-{suffix}"

    orders = [
        SubscriptionOrderCreate(
            payload=payloads[index],
            telegram_user_id=telegram_ids[index],
            username=f"postgres-shared-signature-{index}",
            login=logins[index],
            currency="SOL",
            total_amount=250_000_000,
            access_days=30,
            recipient_wallet=RECIPIENT,
            payment_reference=f"pgshared-{suffix[:20]}-{index}",
            payment_url=(
                f"solana:{RECIPIENT}?reference=pgshared-{suffix[:20]}-{index}"
            ),
        )
        for index in range(2)
    ]

    try:
        async with sessions() as session:
            session.add_all(
                [
                    User(
                        email=logins[index],
                        telegram_id=str(telegram_ids[index]),
                        is_active=True,
                    )
                    for index in range(2)
                ]
            )
            await session.commit()

        for order_payload in orders:
            async with sessions() as session:
                created = await create_subscription_order(session, order_payload)
                assert created.status == "pending"

        async def settle(order_payload: str) -> str:
            async with sessions() as session:
                try:
                    order, _, _, _ = await complete_subscription_order(
                        session,
                        order_payload,
                        SubscriptionOrderComplete(
                            password="S" * 32,
                            payment_signature=shared_signature,
                        ),
                        encryption_key=f"pg-test-key-{suffix}",
                    )
                    return order.status
                except SubscriptionConflictError:
                    return "rejected"

        outcomes = await asyncio.wait_for(
            asyncio.gather(*(settle(payload) for payload in payloads)),
            timeout=20,
        )
        assert sorted(outcomes) == ["paid", "rejected"]

        async with sessions() as session:
            persisted = (
                await session.scalars(
                    select(SubscriptionOrder).where(
                        SubscriptionOrder.payload.in_(payloads)
                    )
                )
            ).all()
            paid_orders = [order for order in persisted if order.status == "paid"]
            pending_orders = [order for order in persisted if order.status == "pending"]
            assert len(paid_orders) == 1
            assert len(pending_orders) == 1
            assert paid_orders[0].payment_signature == shared_signature
            assert pending_orders[0].payment_signature is None
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionOrder).where(
                    SubscriptionOrder.login.in_(logins)
                )
            )
            await session.execute(delete(User).where(User.email.in_(logins)))
            await session.commit()
        await engine.dispose()


@pytest.mark.asyncio
async def test_postgres_concurrent_admin_recovery_is_idempotent():
    """Two admins recovering one timely payment must issue only one credential."""
    from datetime import UTC, datetime, timedelta

    database_url = _disposable_ci_database_url()
    engine = create_async_engine(database_url, pool_size=5, max_overflow=0)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    suffix = uuid4().hex
    login = f"pgr{suffix[:19]}"
    telegram_user_id = int(suffix[:12], 16) + 1
    payload = f"sub:{uuid4().hex}"
    signature = f"pg-recovery-{suffix}"

    checkout = SubscriptionOrderCreate(
        payload=payload,
        telegram_user_id=telegram_user_id,
        username="postgres-recovery",
        login=login,
        currency="SOL",
        total_amount=250_000_000,
        access_days=30,
        recipient_wallet=RECIPIENT,
        payment_reference=f"pgrec-{suffix[:24]}",
        payment_url=f"solana:{RECIPIENT}?reference=pgrec-{suffix[:24]}",
    )
    encryption_key = f"pg-recovery-key-{suffix}"

    try:
        async with sessions() as session:
            session.add(User(
                email=login,
                telegram_id=str(telegram_user_id),
                is_active=True,
            ))
            await session.commit()

        async with sessions() as session:
            order = await create_subscription_order(session, checkout)
            order.status = "expired"
            order.expires_at = datetime.now(UTC) - timedelta(minutes=5)
            await session.commit()
            timely_block_time = int(order.expires_at.timestamp()) - 60

        async with sessions() as session:
            evidence, _ = await record_subscription_payment_evidence(
                session,
                payload,
                signature,
                block_time=timely_block_time,
                slot=987654321,
            )
            assert evidence.block_time == timely_block_time

        async def recover(password: str) -> tuple[str, bool]:
            async with sessions() as session:
                order, recovered_password, _, already_paid = (
                    await complete_subscription_order(
                        session,
                        payload,
                        SubscriptionOrderComplete(
                            password=password,
                            payment_signature=signature,
                        ),
                        encryption_key=encryption_key,
                        allow_expired_verified_evidence=True,
                    )
                )
                return recovered_password, already_paid

        outcomes = await asyncio.wait_for(
            asyncio.gather(recover("A" * 32), recover("B" * 32)),
            timeout=20,
        )
        passwords = {password for password, _ in outcomes}
        assert len(passwords) == 1
        assert sorted(already_paid for _, already_paid in outcomes) == [False, True]

        async with sessions() as session:
            persisted_order = await session.get(SubscriptionOrder, payload)
            persisted_user = await session.scalar(
                select(User).where(User.telegram_id == str(telegram_user_id))
            )
            assert persisted_order is not None
            assert persisted_order.status == "paid"
            assert persisted_order.payment_signature == signature
            audit_events = (
                await session.scalars(
                    select(SubscriptionOrderAuditEvent).where(
                        SubscriptionOrderAuditEvent.order_payload == payload
                    )
                )
            ).all()
            assert len(audit_events) == 1
            assert audit_events[0].event_type == "admin_recovery_settled"
            assert audit_events[0].payment_signature == signature
            assert persisted_user is not None and persisted_user.is_active
    finally:
        async with sessions() as session:
            await session.execute(
                delete(SubscriptionPaymentEvidence).where(
                    SubscriptionPaymentEvidence.order_payload == payload
                )
            )
            await session.execute(
                delete(SubscriptionOrderAuditEvent).where(
                    SubscriptionOrderAuditEvent.order_payload == payload
                )
            )
            await session.execute(
                delete(SubscriptionOrder).where(SubscriptionOrder.payload == payload)
            )
            await session.execute(delete(User).where(User.email == login))
            await session.commit()
        await engine.dispose()
