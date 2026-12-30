"""Transaction races against a dedicated loopback PostgreSQL test database."""

from __future__ import annotations

import asyncio
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from app.db.base import Base
from app.models.analytics import Token, Wallet, WalletLink, WalletTrade
from app.services.etl import sync_wallet_links_and_top_wallets
from sqlalchemy import delete, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest_asyncio.fixture
async def pg_factory():
    url = os.getenv("ETL_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set ETL_TEST_POSTGRES_URL for the mandatory CI PostgreSQL rehearsal")
    parsed = make_url(url)
    if parsed.host not in ("127.0.0.1", "localhost") or not (parsed.database or "").endswith(
        ("_test", "_ci")
    ):
        pytest.fail("ETL PostgreSQL tests require a loopback *_test or *_ci database")
    schema = "etl_test_" + uuid4().hex
    admin = create_async_engine(url)
    async with admin.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(url, connect_args={"server_settings": {"search_path": schema}})
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with admin.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


async def seed(factory):
    now = datetime.now(UTC)
    async with factory() as session:
        wallets = [
            Wallet(wallet_address="pair-a", first_seen_date=now),
            Wallet(wallet_address="pair-b", first_seen_date=now),
        ]
        token = Token(mint_address="shared")
        session.add_all([*wallets, token])
        await session.flush()
        session.add_all(
            [WalletTrade(wallet_id=w.id, token_id=token.id, buy_timestamp=now) for w in wallets]
        )
        await session.commit()
        return [w.id for w in wallets], now


@pytest.mark.asyncio
async def test_two_workers_insert_and_repair_without_duplicate_contributions(pg_factory):
    await seed(pg_factory)
    start = asyncio.Event()

    async def worker():
        async with pg_factory() as session:
            await start.wait()
            created = await sync_wallet_links_and_top_wallets(session)
            await session.commit()
            return created

    tasks = [asyncio.create_task(worker()) for _ in range(2)]
    start.set()
    assert sorted(await asyncio.wait_for(asyncio.gather(*tasks), timeout=15)) == [0, 1]
    async with pg_factory() as session:
        link = (await session.scalars(select(WalletLink))).one()
        assert link.wallet_a_id < link.wallet_b_id
        assert link.shared_tokens_count == 1
        link.shared_tokens_count = 999
        link.similarity_score = 999
        await session.commit()
    assert await worker() == 0
    async with pg_factory() as session:
        link = (await session.scalars(select(WalletLink))).one()
        assert link.shared_tokens_count == 1
        assert link.similarity_score == 1.0
        with pytest.raises(IntegrityError):
            async with session.begin_nested():
                session.add(WalletLink(wallet_a_id=link.wallet_a_id, wallet_b_id=link.wallet_b_id))
                await session.flush()


@pytest.mark.asyncio
async def test_waiting_worker_derives_after_lock_and_refreshes_loaded_objects(pg_factory):
    wallet_ids, now = await seed(pg_factory)
    async with pg_factory() as initial:
        await sync_wallet_links_and_top_wallets(initial)
        await initial.commit()
    async with pg_factory() as older, pg_factory() as owner:
        cached = (await older.scalars(select(WalletLink))).one()
        assert cached.shared_tokens_count == 1
        await owner.execute(text("SELECT pg_advisory_xact_lock(21804, 1)"))
        waiting = asyncio.create_task(sync_wallet_links_and_top_wallets(older))
        try:
            # Wait for the real server to confirm that the second worker waits.
            async with pg_factory() as probe:
                for _ in range(100):
                    blocked = await probe.scalar(
                        text(
                            "SELECT count(*) FROM pg_locks WHERE locktype='advisory' "
                            "AND classid=21804 AND objid=1 AND NOT granted"
                        )
                    )
                    if blocked:
                        break
                    await asyncio.sleep(0.02)
                else:
                    pytest.fail("Refresh did not wait for transaction ownership")
            token = Token(mint_address="new-shared")
            owner.add(token)
            await owner.flush()
            owner.add_all(
                [
                    WalletTrade(
                        wallet_id=w, token_id=token.id, buy_timestamp=now + timedelta(seconds=1)
                    )
                    for w in wallet_ids
                ]
            )
            await sync_wallet_links_and_top_wallets(owner)
            await owner.commit()
            assert await asyncio.wait_for(waiting, timeout=10) == 0
            await older.commit()
            assert cached.shared_tokens_count == 2
            assert cached.similarity_score == 2
        finally:
            if not waiting.done():
                waiting.cancel()
                await asyncio.gather(waiting, return_exceptions=True)
    # Removal must also be reconstructed instead of retained after a rerun.
    async with pg_factory() as session:
        await session.execute(delete(WalletTrade))
        await sync_wallet_links_and_top_wallets(session)
        await session.commit()
    async with pg_factory() as session:
        link = (await session.scalars(select(WalletLink))).one()
        assert link.shared_tokens_count == 0
        assert link.first_interaction_date is None


@pytest.mark.asyncio
async def test_repeatable_read_is_rejected_before_deriving_a_stale_snapshot(pg_factory):
    async with pg_factory() as session:
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
        with pytest.raises(RuntimeError, match="READ COMMITTED"):
            await sync_wallet_links_and_top_wallets(session)
