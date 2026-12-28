import asyncio
import datetime as dt
import importlib.util
import pathlib
from dataclasses import replace
from decimal import Decimal
from uuid import uuid4

import base58
import pytest
import pytest_asyncio
from alembic.migration import MigrationContext
from alembic.operations import Operations
from app.db.base import Base
from app.models.subscription_order import SubscriptionOrder
from app.models.subscription_payment_evidence import SubscriptionPaymentEvidence
from app.models.subscription_settings import SubscriptionSettings
from app.models.user import User
from app.models.web_subscription_order import SubscriptionPaymentClaim, WebSubscriptionOrder
from app.schemas.subscription import SubscriptionOrderComplete
from app.services.subscriptions import (
    SubscriptionConflictError,
    complete_subscription_order,
    record_subscription_payment_evidence,
)
from app.services.web_subscriptions import (
    USDT_MINT,
    VerifiedWebPayment,
    create_web_order,
    get_web_order,
    settle_web_order,
)
from sqlalchemy import create_engine, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


def addr(byte):
    return base58.b58encode(bytes([byte]) * 32).decode()


def sig(byte):
    return base58.b58encode(bytes([byte]) * 64).decode()


RECIPIENT = addr(8)
OWNER = str(uuid4())
OWNER2 = str(uuid4())


@pytest_asyncio.fixture
async def sessions(tmp_path):
    e = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "fixture.sqlite3"))
    async with e.begin() as conn:
        await conn.run_sync(
            lambda c: Base.metadata.create_all(
                c,
                tables=[
                    User.__table__,
                    SubscriptionSettings.__table__,
                    SubscriptionOrder.__table__,
                    SubscriptionPaymentEvidence.__table__,
                    WebSubscriptionOrder.__table__,
                    SubscriptionPaymentClaim.__table__,
                ],
            )
        )
    s = async_sessionmaker(e, expire_on_commit=False)
    async with s() as db:
        db.add_all(
            [
                User(
                    id=OWNER,
                    email="owner@example.test",
                    hashed_password="preserve-hash",
                    telegram_id="123",
                    telegram_username="keep",
                    wallet_address=addr(11),
                    is_active=True,
                ),
                User(id=OWNER2, email="other@example.test", is_active=True),
                SubscriptionSettings(
                    id=1,
                    monthly_price_sol=Decimal("0.125"),
                    monthly_price_usdt=Decimal("19.123456"),
                    solana_recipient_wallet=RECIPIENT,
                ),
            ]
        )
        await db.commit()
    yield s
    await e.dispose()


async def order(db, currency, key=None, ref=3, owner=OWNER):
    amount = 125000000 if currency == "SOL" else 19123456
    decimal = "0.125" if currency == "SOL" else "19.123456"
    reference = addr(ref)
    url = f"solana:{RECIPIENT}?amount={decimal}&reference={reference}"
    if currency == "USDT":
        url += "&spl-token=" + USDT_MINT
    return await create_web_order(
        db,
        owner_id=owner,
        idempotency_key=key or str(uuid4()),
        currency=currency,
        total_amount=amount,
        recipient_wallet=RECIPIENT,
        payment_reference=reference,
        payment_url=url,
    )


def proof(o, signature=None, **changes):
    p = VerifiedWebPayment(
        signature=signature or sig(9),
        reference=o.payment_reference,
        recipient=o.recipient_wallet,
        currency=o.currency,
        total_amount=o.total_amount,
        mint=o.mint,
        block_time=int(dt.datetime.now(dt.UTC).timestamp()),
        slot=100,
    )
    return replace(p, **changes)


@pytest.mark.asyncio
async def test_both_currencies_extend_actual_user_only_once(sessions):
    async with sessions() as db:
        previous = None
        for n, currency in enumerate(("SOL", "USDT")):
            key = str(uuid4())
            o = await order(db, currency, key=key, ref=n + 1)
            assert (await order(db, currency, key=key, ref=n + 25)).id == o.id
            with pytest.raises(SubscriptionConflictError):
                await order(db, currency, ref=n + 45)
            # session rollback expires ORM fields; get canonical record again
            o = await db.scalar(
                select(WebSubscriptionOrder).where(WebSubscriptionOrder.idempotency_key == key)
            )
            oid = o.id
            p = proof(o, sig(n + 10))
            paid, until, reused = await settle_web_order(
                db, owner_id=OWNER, order_id=oid, evidence=p
            )
            assert paid.status == "paid" and not reused
            assert await get_web_order(db, owner_id=OWNER2, order_id=oid) is None
            _, again, reused = await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=p)
            assert reused and until == again
            if previous:
                assert until - previous == dt.timedelta(days=30)
            previous = until
        u = await db.get(User, OWNER)
        assert (
            u.email,
            u.hashed_password,
            u.telegram_id,
            u.telegram_username,
            u.wallet_address,
        ) == ("owner@example.test", "preserve-hash", "123", "keep", addr(11))
        assert u.subscription_expires_at.replace(tzinfo=dt.UTC) == previous


@pytest.mark.asyncio
async def test_order_snapshot_and_proof_binding(sessions):
    async with sessions() as db:
        key = str(uuid4())
        o = await order(db, "USDT", key=key)
        oid = o.id
        correct = proof(o)
        cfg = await db.get(SubscriptionSettings, 1)
        cfg.monthly_price_usdt = Decimal("0")
        await db.commit()
        assert (await order(db, "USDT", key=key, ref=9)).total_amount == 19123456
        for changes in (
            {"mint": None},
            {"recipient": addr(21)},
            {"reference": addr(22)},
            {"total_amount": 1},
            {"slot": -1},
            {"block_time": 1},
        ):
            with pytest.raises(SubscriptionConflictError):
                await settle_web_order(
                    db, owner_id=OWNER, order_id=oid, evidence=replace(correct, **changes)
                )
        assert (await db.get(User, OWNER)).subscription_expires_at is None
        await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=correct)


@pytest.mark.asyncio
async def test_cross_channel_registry_both_directions_and_late(sessions):
    async with sessions() as db:
        # Legacy Telegram proof first.
        db.add(
            SubscriptionOrder(
                payload="telegram-one",
                telegram_user_id=777,
                login="legacy_one",
                currency="SOL",
                total_amount=125000000,
                recipient_wallet=RECIPIENT,
                payment_reference=addr(31),
                payment_url="solana:fixture",
            )
        )
        db.add(
            SubscriptionOrder(
                payload="telegram-two",
                telegram_user_id=778,
                login="legacy_two",
                currency="SOL",
                total_amount=125000000,
                recipient_wallet=RECIPIENT,
                payment_reference=addr(32),
                payment_url="solana:fixture",
            )
        )
        await db.commit()
        await record_subscription_payment_evidence(
            db, "telegram-one", sig(40), block_time=100, slot=1
        )
        o = await order(db, "SOL")
        oid = o.id
        p = proof(o, sig(40))
        p2 = proof(o, sig(41))
        with pytest.raises(SubscriptionConflictError):
            await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=p)
        await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=p2)
        with pytest.raises(SubscriptionConflictError):
            await record_subscription_payment_evidence(
                db, "telegram-two", sig(41), block_time=100, slot=1
            )
        with pytest.raises(SubscriptionConflictError):
            await complete_subscription_order(
                db,
                "telegram-two",
                SubscriptionOrderComplete(password="a" * 32, payment_signature=sig(41)),
                encryption_key="fixture",
            )
        o2 = await order(db, "USDT", ref=14)
        o2id = o2.id
        # Simulate checkout deadline after receipt was mined.
        o2.created_at = dt.datetime.now(dt.UTC) - dt.timedelta(hours=1)
        o2.expires_at = dt.datetime.now(dt.UTC) - dt.timedelta(seconds=1)
        await db.commit()
        p3 = proof(o2, sig(42))
        user_before = (await db.get(User, OWNER)).subscription_expires_at
        q, until, _ = await settle_web_order(db, owner_id=OWNER, order_id=o2id, evidence=p3)
        assert q.status == "reconciliation_required" and until is None
        assert (await db.get(User, OWNER)).subscription_expires_at == user_before


@pytest.mark.asyncio
async def test_concurrent_credit_once(sessions):
    async with sessions() as db:
        o = await order(db, "SOL")
        oid = o.id
        p = proof(o)

    async def verify():
        async with sessions() as db:
            return await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=p)

    results = await asyncio.gather(verify(), verify(), return_exceptions=True)
    successes = [r for r in results if not isinstance(r, Exception)]
    assert successes and all(r[0].status == "paid" for r in successes)
    if len(successes) == 2:
        assert successes[0][1] == successes[1][1]
    async with sessions() as db:
        q = await get_web_order(db, owner_id=OWNER, order_id=oid)
        _, again, _ = await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=p)
        assert q.subscription_expires_at.replace(tzinfo=dt.UTC) == again
        assert again - dt.datetime.now(dt.UTC) < dt.timedelta(days=31)


def test_migration_backfill_and_conflict():
    revision = (
        pathlib.Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "0036_web_subscription_claims.py"
    )
    spec = importlib.util.spec_from_file_location("revision", revision)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    for conflict in (False, True):
        engine = create_engine("sqlite://")
        with engine.begin() as conn:
            Base.metadata.create_all(
                conn,
                tables=[
                    User.__table__,
                    SubscriptionOrder.__table__,
                    SubscriptionPaymentEvidence.__table__,
                ],
            )
            for i in ("a", "b"):
                conn.execute(
                    text(
                        "INSERT INTO subscription_orders(payload,telegram_user_id,login,currency,"
                        "total_amount,access_days,status,created_at,expires_at,"
                        "updated_at,payment_signature)"
                        "\n                    VALUES(:id,1,:id,'SOL',1,30,'paid',"
                        "CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,:sig)"
                    ),
                    {"id": i, "sig": sig(3) if i == "a" else None},
                )
            conn.execute(
                text(
                    "INSERT INTO subscription_payment_evidence(order_payload,payment_signature,"
                    "observed_at) VALUES(:id,:sig,CURRENT_TIMESTAMP)"
                ),
                {"id": "b" if conflict else "a", "sig": sig(3)},
            )
            m.op = Operations(MigrationContext.configure(conn))
            if conflict:
                with pytest.raises(RuntimeError, match="Conflicting legacy"):
                    m.upgrade()
            else:
                m.upgrade()
                assert conn.execute(
                    text("SELECT channel,order_id FROM subscription_payment_claims")
                ).all() == [("telegram", "a")]
        engine.dispose()


@pytest.mark.asyncio
async def test_concurrent_global_signature_registry_and_test_policy(sessions, monkeypatch):
    async with sessions() as db:
        cfg = await db.get(SubscriptionSettings, 1)
        cfg.monthly_price_sol = Decimal("0")
        await db.commit()
        key = str(uuid4())
        url = f"solana:{RECIPIENT}?amount=0.125&reference={addr(29)}"

        async def create_with_policy():
            return await create_web_order(
                db,
                owner_id=OWNER,
                idempotency_key=key,
                currency="SOL",
                total_amount=125000000,
                recipient_wallet=RECIPIENT,
                payment_reference=addr(29),
                payment_url=url,
                price_policy=lambda c: (125000000, RECIPIENT),
            )

        monkeypatch.setenv("POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE", "0")
        with pytest.raises(SubscriptionConflictError):
            await create_with_policy()
        monkeypatch.setenv("POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE", "1")
        monkeypatch.setenv("ENVIRONMENT", "test")
        o = await create_with_policy()
        oid = o.id
        p = proof(o, sig(55))
        db.add(
            SubscriptionOrder(
                payload="telegram-race",
                telegram_user_id=777,
                login="legacy_race",
                currency="SOL",
                total_amount=125000000,
                recipient_wallet=RECIPIENT,
                payment_reference=addr(30),
                payment_url="solana:fixture",
            )
        )
        await db.commit()

    async def web():
        async with sessions() as db:
            return await settle_web_order(db, owner_id=OWNER, order_id=oid, evidence=p)

    async def legacy():
        async with sessions() as db:
            return await record_subscription_payment_evidence(
                db, "telegram-race", p.signature, block_time=p.block_time, slot=p.slot
            )

    outcomes = await asyncio.gather(web(), legacy(), return_exceptions=True)
    assert sum(not isinstance(x, Exception) for x in outcomes) == 1
    async with sessions() as db:
        registry = await db.get(SubscriptionPaymentClaim, p.signature)
        assert registry is not None
        user = await db.get(User, OWNER)
        assert (user.subscription_expires_at is not None) == (registry.channel == "web")
        assert (await db.get(SubscriptionSettings, 1)).monthly_price_sol == 0


@pytest.mark.asyncio
async def test_exact_common_max_units(sessions, monkeypatch):
    monkeypatch.setenv("POTAPOFF_LOCAL_WEB_CHECKOUT_TEST_MODE", "1")
    monkeypatch.setenv("ENVIRONMENT", "test")
    async with sessions() as db:
        amount = 9007199254740991
        ref = addr(51)
        url = f"solana:{RECIPIENT}?amount=9007199.254740991&reference={ref}"
        o = await create_web_order(
            db,
            owner_id=OWNER,
            idempotency_key=str(uuid4()),
            currency="SOL",
            total_amount=amount,
            recipient_wallet=RECIPIENT,
            payment_reference=ref,
            payment_url=url,
            price_policy=lambda c: (amount, RECIPIENT),
        )
        assert o.total_amount == amount
        with pytest.raises(SubscriptionConflictError):
            await create_web_order(
                db,
                owner_id=OWNER2,
                idempotency_key=str(uuid4()),
                currency="SOL",
                total_amount=amount + 1,
                recipient_wallet=RECIPIENT,
                payment_reference=addr(52),
                payment_url=url,
                price_policy=lambda c: (amount + 1, RECIPIENT),
            )


@pytest.mark.asyncio
async def test_legacy_paid_and_demo_unchanged(sessions):
    async with sessions() as db:
        db.add(
            SubscriptionOrder(
                payload="telegram-paid",
                telegram_user_id=777,
                login="legacy_paid",
                currency="SOL",
                total_amount=125000000,
                recipient_wallet=RECIPIENT,
                payment_reference=addr(60),
                payment_url="solana:fixture",
            )
        )
        db.add(
            SubscriptionOrder(
                payload="telegram-demo",
                telegram_user_id=778,
                login="legacy_demo",
                currency="DEMO",
                total_amount=0,
                access_days=7,
            )
        )
        await db.commit()
        payment = sig(60)
        await record_subscription_payment_evidence(
            db, "telegram-paid", payment, block_time=100, slot=1
        )
        await record_subscription_payment_evidence(
            db, "telegram-paid", payment, block_time=100, slot=1
        )
        completed, password, until, again = await complete_subscription_order(
            db,
            "telegram-paid",
            SubscriptionOrderComplete(password="a" * 32, payment_signature=payment),
            encryption_key="fixture",
        )
        assert completed.status == "paid" and password == "a" * 32 and not again
        _, password_reused, until_reused, again = await complete_subscription_order(
            db,
            "telegram-paid",
            SubscriptionOrderComplete(password="b" * 32, payment_signature=payment),
            encryption_key="fixture",
        )
        assert again and password_reused == password and until_reused == until
        claim = await db.get(SubscriptionPaymentClaim, payment)
        assert claim.channel == "telegram" and claim.order_id == "telegram-paid"
        demo, _, _, _ = await complete_subscription_order(
            db,
            "telegram-demo",
            SubscriptionOrderComplete(password="c" * 32),
            encryption_key="fixture",
        )
        assert demo.status == "paid" and demo.payment_signature is None
