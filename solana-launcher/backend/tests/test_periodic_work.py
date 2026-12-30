from datetime import UTC, datetime, timedelta

import pytest
from app.models.analytics import Token, TokenMetric, Wallet, WalletTrade
from app.models.periodic_run import PeriodicRun
from app.services import etl, periodic_work
from app.services.periodic_work import OPERATIONS, execute, run_key
from sqlalchemy import func, select


@pytest.mark.parametrize("task", OPERATIONS)
@pytest.mark.asyncio
async def test_every_operation_has_atomic_completion_and_deduplication(test_app, monkeypatch, task):
    monkeypatch.delenv("SOLANA_TRACKER_API_KEY", raising=False)

    async def tokens(*args):
        return [etl.TokenSourcePayload(mint_address="periodic-token")]

    async def metrics(*args):
        return {"price": {"data": {"value": 2.0}}}

    async def social(*args):
        return {}

    monkeypatch.setattr(etl, "fetch_pumpfun_tokens", tokens)
    monkeypatch.setattr(etl, "fetch_birdeye_metrics", metrics)
    monkeypatch.setattr(etl, "fetch_social_links_from_source", social)
    now = datetime.now(UTC).replace(microsecond=0)
    key = run_key(task, now)
    factory = test_app.state.sessionmaker
    async with factory() as session:
        wallets = [Wallet(wallet_address="periodic-a"), Wallet(wallet_address="periodic-b")]
        token = Token(mint_address="periodic-token")
        session.add_all([*wallets, token])
        await session.flush()
        session.add_all(
            [WalletTrade(wallet_id=w.id, token_id=token.id, buy_timestamp=now) for w in wallets]
        )
        session.add(PeriodicRun(key=key, task_name=task, scheduled_for=now))
        await session.commit()
    async with factory() as session:
        async with session.begin():
            first = await execute(session, key)
        assert first["state"] == "done" and first["deduplicated"] is False
    async with factory() as session:
        async with session.begin():
            duplicate = await execute(session, key)
        assert duplicate == {**first, "deduplicated": True}
        if task == OPERATIONS[1]:
            assert await session.scalar(select(func.count()).select_from(TokenMetric)) == 1
    # Even the evaluator's normally internal commit must belong to the caller.
    later = now - timedelta(days=1)
    another_key = run_key(task, later)
    async with factory() as session:
        session.add(PeriodicRun(key=another_key, task_name=task, scheduled_for=later))
        await session.commit()
    async with factory() as session:
        before_metrics = await session.scalar(select(func.count()).select_from(TokenMetric))
        await execute(session, another_key)
        await session.rollback()
    async with factory() as session:
        assert (await session.get(PeriodicRun, another_key)).status == "pending"
        assert await session.scalar(select(func.count()).select_from(TokenMetric)) == before_metrics


@pytest.mark.asyncio
async def test_partial_business_write_rolls_back_with_completion(test_app, monkeypatch):
    now = datetime.now(UTC).replace(microsecond=0)
    key = run_key(OPERATIONS[0], now)
    factory = test_app.state.sessionmaker
    async with factory() as session:
        session.add(PeriodicRun(key=key, task_name=OPERATIONS[0], scheduled_for=now))
        await session.commit()

    async def broken(session, task):
        session.add(Token(mint_address="rolled-back-token"))
        await session.flush()
        raise RuntimeError("synthetic failure after business write")

    monkeypatch.setattr(periodic_work, "invoke", broken)
    async with factory() as session:
        with pytest.raises(RuntimeError, match="synthetic failure"):
            async with session.begin():
                await execute(session, key)
    async with factory() as session:
        assert (await session.get(PeriodicRun, key)).status == "pending"
        assert await session.scalar(select(func.count()).select_from(Token)) == 0


def test_unknown_side_effects_and_unsupported_options_fail_closed():
    with pytest.raises(ValueError):
        periodic_work.schedules({"unsafe": {"task": "payments.send", "schedule": 300}})
    with pytest.raises(ValueError):
        periodic_work.schedules({"args": {"task": OPERATIONS[0], "schedule": 300, "args": [1]}})
