from __future__ import annotations

import asyncio
import os
from uuid import uuid4

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.models.subscription_order import SubscriptionOrder
from app.models.user import User
from app.schemas.subscription import SubscriptionOrderCreate
from app.services.subscriptions import create_subscription_order

RECIPIENT = "11111111111111111111111111111111"


@pytest.mark.asyncio
async def test_concurrent_postgres_checkout_retries_reuse_one_pending_order():
    """Exercise the real order -> user row-lock sequence with concurrent PostgreSQL sessions."""
    database_url = os.getenv("DATABASE_URL", "")
    if not database_url.startswith("postgresql+asyncpg://"):
        pytest.skip("requires the disposable PostgreSQL service configured by predeploy CI")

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
