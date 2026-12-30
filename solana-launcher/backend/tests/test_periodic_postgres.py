import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from app.cli.celery_beat_health import check
from app.models.analytics import Token, TokenMetric
from app.models.periodic_run import PeriodicHeartbeat, PeriodicRun
from app.services import etl
from app.services.periodic_work import MAX_DISPATCHES, OPERATIONS, execute, reconcile, run_key
from sqlalchemy import func, select, text

pytest_plugins = ["test_etl_wallet_link_postgres"]


@pytest.mark.parametrize("value", [float("nan"), float("inf"), True, None])
async def test_provider_metrics_survive_strict_postgres_json(pg_factory, monkeypatch, value):
    async def metrics(*args):
        return {
            "price": None if value is None else {"data": {"value": value}},
            "volume24h": "Infinity",
            "txCount24h": "4294967296" if value is True else None,
            "holderCount": 42,
            "extra": [{"bad": float("-inf"), "keep": False}],
        }

    async def social(*args):
        return {}

    monkeypatch.setattr(etl, "fetch_birdeye_metrics", metrics)
    monkeypatch.setattr(etl, "fetch_social_links_from_source", social)
    async with pg_factory() as session:
        session.add(Token(mint_address="bad-metrics"))
        await session.commit()
        assert await etl.sync_metrics_for_active_tokens(session) == 1
        await session.commit()
    async with pg_factory() as session:
        metric = (await session.scalars(select(TokenMetric))).one()
        assert metric.price_usd is metric.ath_usd is metric.ath_date is None
        assert metric.tx_count_24h is metric.volume_24h is None
        assert metric.holder_count == 42
        assert metric.social_engagements["extra"] == [{"bad": None, "keep": False}]


@pytest.mark.asyncio
async def test_duplicate_workers_commit_one_metric_and_completion(pg_factory, monkeypatch):
    async def metrics(*args):
        return {"price": {"data": {"value": 2}}}

    async def social(*args):
        return {}

    monkeypatch.setattr(etl, "fetch_birdeye_metrics", metrics)
    monkeypatch.setattr(etl, "fetch_social_links_from_source", social)
    async with pg_factory() as session:
        session.add(Token(mint_address="periodic-pg-token"))
        await session.commit()
    keys = []

    async def publish(key, attempt):
        assert attempt == 1
        keys.append(key)

    entries = {"metrics": {"task": OPERATIONS[1], "schedule": 86400}}
    await reconcile(pg_factory, entries, publish)
    assert len(keys) == 1

    async def worker():
        async with pg_factory() as session:
            async with session.begin():
                return await execute(session, keys[0])

    results = await asyncio.wait_for(asyncio.gather(worker(), worker()), timeout=20)
    assert sorted(result["deduplicated"] for result in results) == [False, True]
    async with pg_factory() as session:
        assert await session.scalar(select(func.count()).select_from(TokenMetric)) == 1
        assert (await session.get(PeriodicRun, keys[0])).status == "done"


@pytest.mark.asyncio
async def test_scheduler_fencing_intent_and_bounded_reconciliation(pg_factory):
    entries = {"links": {"task": OPERATIONS[2], "schedule": 86400}}
    published = []

    async def publish(key, attempt):
        assert attempt == len(published) + 1
        published.append(key)

    async with pg_factory() as leader:
        await leader.execute(text("SELECT pg_advisory_xact_lock(21804, 3)"))
        assert (await reconcile(pg_factory, entries, publish))["leader"] == 0
    assert not published

    async def lost_broker(key, attempt):
        raise OSError("synthetic unavailable broker")

    with pytest.raises(OSError):
        await reconcile(pg_factory, entries, lost_broker)
    async with pg_factory() as session:
        row = (await session.scalars(select(PeriodicRun))).one()
        assert row.status == "pending" and row.dispatches == 0
    results = await asyncio.gather(
        reconcile(pg_factory, entries, publish), reconcile(pg_factory, entries, publish)
    )
    assert sum(result["published"] for result in results) == len(published) == 1
    async with pg_factory() as session:
        row = (await session.scalars(select(PeriodicRun))).one()
        row.last_dispatched_at = datetime.now(UTC) - timedelta(days=1)
        await session.commit()
        await session.execute(select(PeriodicRun).with_for_update())
        assert (await reconcile(pg_factory, entries, publish))["published"] == 0
    assert (await reconcile(pg_factory, entries, publish))["published"] == 1
    assert published[0] == published[1]
    async with pg_factory() as session:
        row = (await session.scalars(select(PeriodicRun))).one()
        row.dispatches = MAX_DISPATCHES
        row.last_dispatched_at = datetime.now(UTC) - timedelta(days=1)
        await session.commit()
    assert (await reconcile(pg_factory, entries, publish))["blocked"] == 1
    assert (await reconcile(pg_factory, entries, publish))["created"] == 0


@pytest.mark.asyncio
async def test_confirm_lost_after_delivery_keeps_earlier_sends_and_reconciles_receipt(pg_factory):
    entries = {
        "links": {"task": OPERATIONS[2], "schedule": 86400},
        "jobs": {"task": OPERATIONS[3], "schedule": 86400},
    }
    sent = []

    async def publish(key, attempt):
        sent.append((key, attempt))
        if len(sent) == 2:
            raise OSError("connection closed after RabbitMQ accepted the message")

    with pytest.raises(OSError):
        await reconcile(pg_factory, entries, publish)
    assert len(sent) == 2
    async with pg_factory() as session:
        assert (await session.get(PeriodicRun, sent[0][0])).dispatches == 1
        assert (await session.get(PeriodicRun, sent[1][0])).dispatches == 0
    async with pg_factory.begin() as session:
        for key, attempt in sent:
            assert not (await execute(session, key, attempt))["deduplicated"]
    async with pg_factory.begin() as session:
        for key, attempt in sent:
            assert (await execute(session, key, attempt))["deduplicated"]
            run = await session.get(PeriodicRun, key)
            assert run.status == "done" and run.dispatches == 1
            assert run.last_dispatched_at is not None
    assert (await reconcile(pg_factory, entries, publish))["published"] == 0
    assert len(sent) == 2


@pytest.mark.asyncio
async def test_health_detects_missing_stale_blocked_and_hung_work(pg_factory):
    async with pg_factory() as session:
        assert not await check(session)
        now = await session.scalar(select(func.now()))
        heartbeat = PeriodicHeartbeat(id=1, tick_at=now)
        session.add(heartbeat)
        await session.flush()
        assert await check(session)
        heartbeat.tick_at = now - timedelta(seconds=61)
        await session.flush()
        assert not await check(session)
        heartbeat.tick_at = now
        key = run_key(OPERATIONS[0], now)
        row = PeriodicRun(key=key, task_name=OPERATIONS[0], scheduled_for=now, status="blocked")
        session.add(row)
        await session.flush()
        assert not await check(session)
        row.status = "pending"
        row.created_at = now - timedelta(seconds=3601)
        await session.flush()
        assert not await check(session)
        row.created_at = now
        await session.flush()
        assert await check(session)
