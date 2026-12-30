from __future__ import annotations

import asyncio

import pytest
from app.models.advanced_intelligence import IntelligenceCalibrationStat, IntelligenceOutcome
from sqlalchemy import func, select

from test_outcome_calibration_transactions import evaluate, snapshot

pytest_plugins = ["test_etl_wallet_link_postgres"]


@pytest.mark.asyncio
@pytest.mark.parametrize("same_snapshot", [True, False])
async def test_concurrent_outcomes_keep_one_contribution_per_snapshot(pg_factory, same_snapshot):
    async with pg_factory() as session:
        session.add_all([snapshot("one"), snapshot("two")])
        await session.commit()
    start = asyncio.Event()

    async def worker(identifier):
        async with pg_factory() as session:
            # Deliberately load the source before the other worker commits.
            from app.models.intelligence_memory import IntelligenceSnapshot

            source = await session.get(IntelligenceSnapshot, identifier)
            await start.wait()
            result = await evaluate(session, source, 3)
            await session.commit()
            return result

    workers = [
        asyncio.create_task(worker("one")),
        asyncio.create_task(worker("one" if same_snapshot else "two")),
    ]
    start.set()
    await asyncio.wait_for(asyncio.gather(*workers), timeout=15)
    async with pg_factory() as session:
        row = (await session.scalars(select(IntelligenceCalibrationStat))).one()
        expected = 1 if same_snapshot else 2
        assert row.sample_count == row.confirmed_count == expected
        assert row.contradicted_count == 0
        assert row.predicted_confidence_sum == pytest.approx(0.8 * expected)
        assert (
            await session.scalar(select(func.count()).select_from(IntelligenceOutcome)) == expected
        )
