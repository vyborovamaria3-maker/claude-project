from __future__ import annotations

import pytest
from app.models.advanced_intelligence import IntelligenceCalibrationStat, IntelligenceOutcome
from app.models.intelligence_memory import IntelligenceSnapshot
from app.services.intelligence_outcomes import persist_outcome_values
from sqlalchemy import func, select


def snapshot(identifier="outcome-race"):
    return IntelligenceSnapshot(
        snapshot_id=identifier,
        mint_address="fixture-mint",
        snapshot_version="fixture-v1",
        graph_version="fixture-v1",
        prompt_version="fixture-model",
        payload={
            "features": [{"key": "combined.alpha", "numericValue": 80}],
        },
    )


async def evaluate(session, source, multiple):
    return await persist_outcome_values(
        session,
        snapshot=source,
        horizon_hours=6,
        baseline_price_usd=1,
        max_price_usd=multiple,
        min_price_usd=1,
        final_price_usd=1,
    )


@pytest.mark.asyncio
async def test_new_calibration_bucket_replays_and_retracts_unknown_outcome(test_app):
    async with test_app.state.sessionmaker() as session:
        source = snapshot()
        session.add(source)
        await session.flush()
        for multiple, confirmed, contradicted, samples in [
            (3, 1, 0, 1),
            (3, 1, 0, 1),
            (1.5, 0, 1, 1),
            (None, 0, 0, 0),
            (None, 0, 0, 0),
            (2, 1, 0, 1),
        ]:
            await evaluate(session, source, multiple)
            await session.flush()
            row = (await session.scalars(select(IntelligenceCalibrationStat))).one()
            assert (row.confirmed_count, row.contradicted_count, row.sample_count) == (
                confirmed,
                contradicted,
                samples,
            )
            assert row.predicted_confidence_sum == pytest.approx(0.8 * samples)
            assert await session.scalar(select(func.count()).select_from(IntelligenceOutcome)) == 1
        await session.commit()


@pytest.mark.asyncio
async def test_unknown_first_evaluation_has_no_calibration_contribution(test_app):
    async with test_app.state.sessionmaker() as session:
        source = snapshot()
        session.add(source)
        await session.flush()
        await evaluate(session, source, None)
        await session.flush()
        assert (
            await session.scalar(select(func.count()).select_from(IntelligenceCalibrationStat)) == 0
        )
