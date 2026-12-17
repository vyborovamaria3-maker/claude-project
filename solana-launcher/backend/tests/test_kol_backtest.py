from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.models.analytics import Token, TokenMetric, Wallet
from app.models.kol_intelligence import KOLProfile, KOLTradeEvent, KOLWalletAttribution
from app.services.kol_backtest import _summary, backtest_kol_signals
from sqlalchemy import delete, select
from tests.conftest import TEST_KOL_INTERNAL_KEY

KOL_HEADERS = {"X-KOL-Internal-Key": TEST_KOL_INTERNAL_KEY}


async def _seed_accumulation_case(test_app):
    now = datetime.now(UTC)
    start = now - timedelta(hours=36)

    async with test_app.state.sessionmaker() as session:
        token = Token(
            mint_address="BacktestToken111111111111111111111111111111",
            name="Backtest Token",
            symbol="BT",
        )
        session.add(token)
        await session.flush()

        for index in range(3):
            wallet = Wallet(
                wallet_address=f"test-wallet-{index}",
                first_seen_date=start - timedelta(days=1),
                tags=["kol"],
            )
            profile = KOLProfile(
                twitter_handle=f"kol_{index}",
                display_name=f"KOL {index}",
                confidence=95,
                verified=True,
            )
            session.add_all([wallet, profile])
            await session.flush()
            attribution = KOLWalletAttribution(
                kol_id=profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet.wallet_address,
                chain="solana",
                confidence=95,
                verified=True,
                source_count=1,
                first_seen_at=start - timedelta(hours=1),
                last_seen_at=now,
            )
            session.add(attribution)
            session.add(
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=wallet.wallet_address,
                    tx_signature=f"backtest-signature-{index}",
                    event_index=1,
                    side="buy",
                    mint_address=token.mint_address,
                    token_symbol=token.symbol,
                    token_name=token.name,
                    amount=100,
                    price_usd=99.0,
                    value_usd=9900.0,
                    source="test",
                    occurred_at=start + timedelta(minutes=index * 10),
                )
            )

        # The third buy triggers at start+20m. Baseline must use the last market
        # price BEFORE the trigger, never the deliberately extreme provider price or
        # the +21m future market price.
        session.add_all(
            [
                TokenMetric(
                    token_id=token.id, timestamp=start + timedelta(minutes=15), price_usd=1.0
                ),
                TokenMetric(
                    token_id=token.id, timestamp=start + timedelta(minutes=21), price_usd=10.0
                ),
                TokenMetric(
                    token_id=token.id,
                    timestamp=start + timedelta(hours=1, minutes=30),
                    price_usd=1.1,
                ),
                TokenMetric(
                    token_id=token.id,
                    timestamp=start + timedelta(hours=6, minutes=30),
                    price_usd=1.2,
                ),
                TokenMetric(
                    token_id=token.id,
                    timestamp=start + timedelta(hours=24, minutes=30),
                    price_usd=1.5,
                ),
            ]
        )
        await session.commit()

    return start


@pytest.mark.asyncio
async def test_backtest_requires_scoped_internal_key(client):
    response = await client.get("/api/v1/kols/internal/backtest")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_backtest_builds_signal_without_future_price_leakage(client, test_app):
    start = await _seed_accumulation_case(test_app)

    response = await client.get(
        "/api/v1/kols/internal/backtest?lookbackDays=7&minKols=3&minConfidence=70&costBps=50",
        headers=KOL_HEADERS,
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["coverage"]["rawSignalTriggers"] == 1
    assert payload["coverage"]["signalsSkippedNoBaseline"] == 0
    assert payload["coverage"]["signals"] == 1
    assert payload["coverage"]["uniqueEvents"] == 3

    signal = payload["signals"][0]
    assert signal["signalType"] == "accumulation"
    assert signal["kolCount"] == 3
    assert signal["baselineSource"] == "token_metric_before_signal"
    assert signal["baselinePriceUsd"] == 1.0
    assert signal["baselinePriceAt"] == (start + timedelta(minutes=15)).isoformat()
    assert len(signal["eventIds"]) == 3
    assert signal["returns"]["1h"]["futurePriceUsd"] == 1.1
    assert signal["returns"]["1h"]["netDirectionalReturnPct"] == 9.5
    assert signal["returns"]["24h"]["netDirectionalReturnPct"] == 49.5
    assert payload["summary"]["byHorizon"]["24h"]["samples"] == 1
    assert payload["summary"]["byHorizon"]["24h"]["winRate"] == 100.0


@pytest.mark.asyncio
async def test_backtest_skips_trigger_without_pre_signal_market_price(test_app):
    await _seed_accumulation_case(test_app)

    async with test_app.state.sessionmaker() as session:
        token = (await session.execute(select(Token))).scalar_one()
        await session.execute(delete(TokenMetric).where(TokenMetric.token_id == token.id))
        event = (
            (
                await session.execute(
                    select(KOLTradeEvent).order_by(KOLTradeEvent.occurred_at.desc())
                )
            )
            .scalars()
            .first()
        )
        assert event is not None
        # Add only a post-trigger market price. The provider event price is populated
        # but must never be used as a backtest entry fallback.
        session.add(
            TokenMetric(
                token_id=token.id,
                timestamp=event.occurred_at + timedelta(minutes=1),
                price_usd=2.0,
            )
        )
        await session.commit()

        payload = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            min_confidence=70,
        )

    assert payload["coverage"]["rawSignalTriggers"] == 1
    assert payload["coverage"]["signalsSkippedNoBaseline"] == 1
    assert payload["coverage"]["signals"] == 0
    assert payload["signals"] == []


@pytest.mark.asyncio
async def test_backtest_dedupes_multiple_labels_for_one_event(test_app):
    await _seed_accumulation_case(test_app)

    async with test_app.state.sessionmaker() as session:
        wallet = (
            await session.execute(select(Wallet).where(Wallet.wallet_address == "test-wallet-0"))
        ).scalar_one()
        weak_profile = KOLProfile(
            twitter_handle="weak_duplicate",
            display_name="Weak Duplicate",
            confidence=70,
            verified=False,
        )
        session.add(weak_profile)
        await session.flush()
        session.add(
            KOLWalletAttribution(
                kol_id=weak_profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet.wallet_address,
                chain="solana",
                confidence=70,
                verified=False,
                source_count=1,
                first_seen_at=datetime.now(UTC) - timedelta(days=2),
                last_seen_at=datetime.now(UTC),
            )
        )
        await session.commit()

        payload = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            min_confidence=70,
            cost_bps=0,
        )

    assert payload["coverage"]["uniqueEvents"] == 3
    assert payload["coverage"]["uniqueTrades"] == 3
    assert payload["coverage"]["signals"] == 1
    signal = payload["signals"][0]
    assert signal["kolCount"] == 3
    assert "weak_duplicate" not in signal["handles"]


@pytest.mark.asyncio
async def test_backtest_defaults_to_point_in_time_attribution(test_app):
    start = await _seed_accumulation_case(test_app)

    async with test_app.state.sessionmaker() as session:
        attributions = list((await session.execute(select(KOLWalletAttribution))).scalars().all())
        for attribution in attributions:
            attribution.first_seen_at = start + timedelta(hours=1)
        await session.commit()

        payload = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
        )

    assert payload["parameters"]["strictAttributionTime"] is True
    assert payload["coverage"]["signals"] == 0


@pytest.mark.asyncio
async def test_backtest_dedupes_case_variants_of_same_x_identity(test_app):
    await _seed_accumulation_case(test_app)

    async with test_app.state.sessionmaker() as session:
        duplicate_identity = (
            await session.execute(
                select(KOLProfile).where(KOLProfile.twitter_handle == "kol_1")
            )
        ).scalar_one()
        duplicate_identity.twitter_handle = "@KOL_0"
        await session.commit()

        payload = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            strict_attribution_time=True,
        )

    assert payload["coverage"]["rawSignalTriggers"] == 0
    assert payload["coverage"]["signals"] == 0


@pytest.mark.asyncio
async def test_strict_attribution_time_excludes_pre_attribution_events(test_app):
    start = await _seed_accumulation_case(test_app)

    async with test_app.state.sessionmaker() as session:
        attributions = list((await session.execute(select(KOLWalletAttribution))).scalars().all())
        for attribution in attributions:
            attribution.first_seen_at = start + timedelta(hours=1)
        await session.commit()

        relaxed = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            strict_attribution_time=False,
        )
        strict = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            strict_attribution_time=True,
        )

    assert relaxed["coverage"]["signals"] == 1
    assert strict["coverage"]["signals"] == 0
    assert "strict" in strict["methodology"]["attributionBias"]



def test_backtest_summary_exposes_risk_adjusted_signal_statistics():
    summary = _summary([10.0, 5.0, -5.0, -10.0])
    assert summary["samples"] == 4
    assert summary["winRate"] == 50.0
    assert summary["risk"]["averageWinPct"] == 7.5
    assert summary["risk"]["averageLossPct"] == -7.5
    assert summary["risk"]["profitFactor"] == 1.0
    assert summary["risk"]["volatilityStdDevPct"] > 0
    assert summary["risk"]["downsideDeviationPct"] > 0
    assert summary["risk"]["interpretation"] == "descriptive_per_signal_not_portfolio_performance"


def test_backtest_summary_ignores_non_finite_returns():
    summary = _summary([10.0, float("inf"), float("nan"), -5.0])
    assert summary["samples"] == 2
    assert summary["winRate"] == 50.0
    assert summary["avgDirectionalReturnPct"] == 2.5



def test_backtest_risk_summary_stays_finite_for_extreme_returns():
    summary = _summary([1e308, 1e308, -1e308])
    assert summary["samples"] == 3
    assert summary["risk"]["profitFactor"] == 2.0
    assert summary["risk"]["volatilityStdDevPct"] is not None
    assert summary["risk"]["downsideDeviationPct"] is not None



def test_backtest_risk_summary_handles_flat_zero_returns():
    summary = _summary([0.0, 0.0, 0.0])
    assert summary["samples"] == 3
    assert summary["winRate"] == 0.0
    assert summary["avgDirectionalReturnPct"] == 0.0
    assert summary["risk"]["volatilityStdDevPct"] == 0.0
    assert summary["risk"]["downsideDeviationPct"] == 0.0
    assert summary["risk"]["returnToVolatility"] is None



def test_backtest_summary_even_median_does_not_overflow():
    summary = _summary([1e308, 1e308])
    assert summary["medianDirectionalReturnPct"] == 1e308
    assert summary["avgDirectionalReturnPct"] == 1e308
    assert summary["risk"]["volatilityStdDevPct"] == 0.0


@pytest.mark.asyncio
async def test_backtest_counts_all_kols_with_the_same_trigger_timestamp(test_app):
    start = await _seed_accumulation_case(test_app)

    async with test_app.state.sessionmaker() as session:
        token = (
            await session.execute(
                select(Token).where(
                    Token.mint_address == "BacktestToken111111111111111111111111111111"
                )
            )
        ).scalar_one()
        wallet = Wallet(
            wallet_address="test-wallet-simultaneous-fourth",
            first_seen_date=start - timedelta(days=1),
            tags=["kol"],
        )
        profile = KOLProfile(
            twitter_handle="kol_3",
            display_name="KOL 3",
            confidence=95,
            verified=True,
        )
        session.add_all([wallet, profile])
        await session.flush()
        session.add_all([
            KOLWalletAttribution(
                kol_id=profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet.wallet_address,
                chain="solana",
                confidence=95,
                verified=True,
                source_count=1,
                first_seen_at=start - timedelta(hours=1),
                last_seen_at=datetime.now(UTC),
            ),
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet.wallet_address,
                tx_signature="backtest-simultaneous-fourth",
                event_index=1,
                side="buy",
                mint_address=token.mint_address,
                token_symbol=token.symbol,
                token_name=token.name,
                amount=100,
                price_usd=99.0,
                value_usd=9900.0,
                source="test",
                occurred_at=start + timedelta(minutes=20),
            ),
        ])
        await session.commit()

        payload = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            strict_attribution_time=True,
        )

    assert payload["coverage"]["rawSignalTriggers"] == 1
    assert payload["coverage"]["signals"] == 1
    signal = payload["signals"][0]
    assert signal["kolCount"] == 4
    assert signal["handles"] == ["kol_0", "kol_1", "kol_2", "kol_3"]


@pytest.mark.asyncio
async def test_backtest_does_not_use_future_market_prices(test_app):
    await _seed_accumulation_case(test_app)
    now = datetime.now(UTC)
    signal_at = now - timedelta(hours=1)

    async with test_app.state.sessionmaker() as session:
        token = (
            await session.execute(
                select(Token).where(
                    Token.mint_address == "BacktestToken111111111111111111111111111111"
                )
            )
        ).scalar_one()
        events = list(
            (
                await session.execute(
                    select(KOLTradeEvent).where(
                        KOLTradeEvent.mint_address == token.mint_address
                    )
                )
            ).scalars().all()
        )
        for event in events:
            event.occurred_at = signal_at

        await session.execute(delete(TokenMetric).where(TokenMetric.token_id == token.id))
        session.add_all([
            TokenMetric(
                token_id=token.id,
                timestamp=signal_at - timedelta(minutes=1),
                price_usd=1.0,
            ),
            TokenMetric(
                token_id=token.id,
                timestamp=now + timedelta(minutes=30),
                price_usd=10.0,
            ),
        ])
        await session.commit()

        payload = await backtest_kol_signals(
            session,
            lookback_days=7,
            min_kols=3,
            strict_attribution_time=True,
        )

    assert payload["coverage"]["signals"] == 1
    assert payload["signals"][0]["returns"]["1h"] is None
