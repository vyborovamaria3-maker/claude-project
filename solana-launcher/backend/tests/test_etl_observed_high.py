from datetime import UTC, datetime, timedelta

import pytest
from app.models.analytics import Token, TokenMetric
from app.services import etl
from sqlalchemy import select


@pytest.mark.parametrize("price", [2.0, None, float("nan"), float("inf"), -1.0])
@pytest.mark.asyncio
async def test_refresh_preserves_observed_high_and_date_when_price_falls_or_is_invalid(
    test_app, monkeypatch, price
):
    high_at = datetime.now(UTC) - timedelta(days=2)
    async with test_app.state.sessionmaker() as session:
        token = Token(mint_address="observed-high-token")
        session.add(token)
        await session.flush()
        session.add(
            TokenMetric(
                token_id=token.id, timestamp=high_at, price_usd=10, ath_usd=10, ath_date=high_at
            )
        )
        await session.commit()

    async def metrics(*args):
        return {"price": {"data": {"value": price}}}

    async def social(*args):
        return {}

    monkeypatch.setattr(etl, "fetch_birdeye_metrics", metrics)
    monkeypatch.setattr(etl, "fetch_social_links_from_source", social)
    async with test_app.state.sessionmaker() as session:
        await etl.sync_metrics_for_active_tokens(session)
        await session.commit()
    async with test_app.state.sessionmaker() as session:
        row = (
            await session.scalars(select(TokenMetric).order_by(TokenMetric.id.desc()).limit(1))
        ).one()
        assert row.ath_usd == 10
        assert row.ath_date.replace(tzinfo=UTC) == high_at
        assert row.price_usd == (2.0 if price == 2.0 else None)


@pytest.mark.asyncio
async def test_refresh_sets_new_observed_high_without_rewriting_history(test_app, monkeypatch):
    prices = iter([12.0, 2.0])

    async def metrics(*args):
        return {"price": {"data": {"value": next(prices)}}}

    async def social(*args):
        return {}

    monkeypatch.setattr(etl, "fetch_birdeye_metrics", metrics)
    monkeypatch.setattr(etl, "fetch_social_links_from_source", social)
    before = datetime.now(UTC) - timedelta(days=2)
    async with test_app.state.sessionmaker() as session:
        token = Token(mint_address="new-high-token")
        session.add(token)
        await session.flush()
        session.add(TokenMetric(token_id=token.id, timestamp=before, price_usd=10))
        await session.commit()
    async with test_app.state.sessionmaker() as session:
        await etl.sync_metrics_for_active_tokens(session)
        await session.commit()
        await etl.sync_metrics_for_active_tokens(session)
        await session.commit()
    async with test_app.state.sessionmaker() as session:
        old, peak, latest = (
            await session.scalars(select(TokenMetric).order_by(TokenMetric.id))
        ).all()
        assert old.ath_usd is None and old.price_usd == 10
        assert peak.ath_usd == peak.price_usd == latest.ath_usd == 12
        assert latest.price_usd == 2
        assert latest.ath_date == peak.ath_date == peak.timestamp
