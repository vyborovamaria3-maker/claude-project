from __future__ import annotations

import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import pytest
from app.models.analytics import Token, TokenMetric, Wallet, WalletLink, WalletTrade
from app.services import cache, etl
from sqlalchemy import func, select

MINT = "So11111111111111111111111111111111111111112"
CACHE_KEY = "pumpfun:tokens:active"
CREATED_AT = datetime(2026, 12, 1, 10, 30, tzinfo=UTC)
MIGRATED_AT = datetime(2026, 12, 2, 11, 45, tzinfo=UTC)


@pytest.fixture
def redis_cache(monkeypatch):
    values: dict[str, str] = {}
    client = AsyncMock()
    client.get.side_effect = values.get

    async def set_value(key, value, *, ex):
        assert ex == 60
        values[key] = value

    client.set.side_effect = set_value
    monkeypatch.setattr(cache, "get_redis_client", lambda: client)
    return values, client


@pytest.mark.parametrize("envelope", [False, True])
async def test_pumpfun_fetch_survives_json_cache_round_trip(
    test_app, monkeypatch, redis_cache, envelope
):
    values, client = redis_cache
    item = {
        "mint": MINT,
        "name": "Fixture token",
        "symbol": "FIX",
        "description": "Offline fixture",
        "creator": "fixture-creator",
        "createdAt": CREATED_AT.isoformat(),
        "migrated": True,
        "migrationDate": MIGRATED_AT.isoformat(),
    }
    request = AsyncMock(return_value={"coins": [item]} if envelope else [item])
    monkeypatch.setattr(etl, "_request_json", request)

    fresh = await etl.fetch_pumpfun_tokens(test_app.state.settings)
    cached = await etl.fetch_pumpfun_tokens(test_app.state.settings)

    assert cached == fresh
    assert cached[0].creation_date == CREATED_AT
    assert cached[0].migration_date == MIGRATED_AT
    assert cached[0].status == "migrated"
    assert cached[0].creator_wallet == "fixture-creator"
    assert json.loads(values[CACHE_KEY])[0]["mint_address"] == MINT
    request.assert_awaited_once()
    client.set.assert_awaited_once()


@pytest.mark.parametrize(
    "date_fields",
    [
        {},
        {"creation_date": None, "migration_date": None},
        {"creation_date": CREATED_AT.isoformat(), "migration_date": MIGRATED_AT.isoformat()},
    ],
)
async def test_existing_pumpfun_cache_rehydrates_dates_for_database(
    test_app, monkeypatch, redis_cache, date_fields
):
    values, client = redis_cache
    values[CACHE_KEY] = json.dumps([{"mint_address": MINT, **date_fields}])
    request = AsyncMock(side_effect=AssertionError("warm cache must avoid provider calls"))
    monkeypatch.setattr(etl, "_request_json", request)

    payloads = await etl.fetch_pumpfun_tokens(test_app.state.settings)
    expected_creation = CREATED_AT if date_fields.get("creation_date") else None
    expected_migration = MIGRATED_AT if date_fields.get("migration_date") else None
    assert payloads[0].creation_date == expected_creation
    assert payloads[0].migration_date == expected_migration

    async with test_app.state.sessionmaker() as session:
        assert await etl.sync_pumpfun_tokens(session, test_app.state.settings) == 1
        await session.commit()
    async with test_app.state.sessionmaker() as session:
        token = (await session.execute(select(Token))).scalar_one()
        assert token.mint_address == MINT
        # SQLite drops offsets when loading DateTime; compare the stored UTC time.
        expected = expected_creation.replace(tzinfo=None) if expected_creation else None
        assert token.creation_date == expected
        expected = expected_migration.replace(tzinfo=None) if expected_migration else None
        assert token.migration_date == expected
    request.assert_not_awaited()
    client.set.assert_not_awaited()


async def test_slotted_metric_payload_is_persisted_with_dates_and_nested_data(test_app):
    async with test_app.state.sessionmaker() as session:
        token = await etl.upsert_token(session, etl.TokenSourcePayload(mint_address=MINT))
        payload = etl.TokenMetricPayload(
            timestamp=CREATED_AT,
            price_usd=1.25,
            ath_usd=2.5,
            ath_date=MIGRATED_AT,
            market_cap=1000,
            holder_count=42,
            twitter_url="https://example.com/fixture",
            social_engagements={"price": {"data": {"value": 1.25}}},
        )
        metric = await etl.add_token_metric(session, token.id, payload)
        assert metric.id is not None
        assert metric.timestamp == CREATED_AT
        await session.commit()

    async with test_app.state.sessionmaker() as session:
        stored = (await session.execute(select(TokenMetric))).scalar_one()
        assert stored.token_id == token.id
        assert stored.timestamp == CREATED_AT.replace(tzinfo=None)
        assert stored.ath_date == MIGRATED_AT.replace(tzinfo=None)
        assert stored.price_usd == 1.25
        assert stored.ath_usd == 2.5
        assert stored.market_cap == 1000
        assert stored.holder_count == 42
        assert stored.twitter_url == "https://example.com/fixture"
        assert stored.social_engagements == {"price": {"data": {"value": 1.25}}}
        assert stored.liquidity_usd is None


async def test_full_collection_persists_metrics_on_cold_and_warm_token_cache(
    test_app, monkeypatch, redis_cache
):
    request = AsyncMock(return_value=[{"mint": MINT, "createdAt": CREATED_AT.isoformat()}])
    monkeypatch.setattr(etl, "_request_json", request)
    monkeypatch.setattr(
        etl, "fetch_birdeye_metrics", AsyncMock(return_value={"price": {"data": {"value": 1.25}}})
    )
    monkeypatch.setattr(etl, "fetch_social_links_from_source", AsyncMock(return_value={}))

    for _ in range(2):
        async with test_app.state.sessionmaker() as session:
            result = await etl.run_full_collection(session, test_app.state.settings)
        assert result == {"tokens": 1, "metrics": 1, "links": 0}

    async with test_app.state.sessionmaker() as session:
        assert await session.scalar(select(func.count()).select_from(Token)) == 1
        metrics = (await session.execute(select(TokenMetric))).scalars().all()
        assert len(metrics) == 2
        assert all(metric.price_usd == 1.25 for metric in metrics)
    request.assert_awaited_once()


async def test_failed_collection_rolls_back_new_tokens(test_app, monkeypatch, redis_cache):
    monkeypatch.setattr(etl, "_request_json", AsyncMock(return_value=[{"mint": MINT}]))
    monkeypatch.setattr(
        etl, "fetch_birdeye_metrics", AsyncMock(side_effect=RuntimeError("fixture metric failure"))
    )

    async with test_app.state.sessionmaker() as session:
        with pytest.raises(RuntimeError, match="fixture metric failure"):
            await etl.run_full_collection(session, test_app.state.settings)
    async with test_app.state.sessionmaker() as session:
        assert await session.scalar(select(func.count()).select_from(Token)) == 0
        assert await session.scalar(select(func.count()).select_from(TokenMetric)) == 0


async def test_wallet_link_refresh_counts_distinct_tokens_without_inflating_retries(test_app):
    async with test_app.state.sessionmaker() as session:
        wallets = [Wallet(wallet_address=f"fixture-wallet-{i}") for i in range(2)]
        session.add_all(wallets)
        await session.flush()
        wallet_ids = [wallet.id for wallet in wallets]
        await session.commit()

    for shared_tokens in range(1, 4):
        async with test_app.state.sessionmaker() as session:
            token = Token(mint_address=f"fixture-shared-token-{shared_tokens}")
            session.add(token)
            await session.flush()
            # Multiple trades in one token must count as one shared token.
            for wallet_id in wallet_ids:
                for hour in (10, 11):
                    session.add(
                        WalletTrade(
                            wallet_id=wallet_id,
                            token_id=token.id,
                            buy_timestamp=CREATED_AT.replace(hour=hour),
                            amount_buy=1,
                            amount_sold=0,
                            still_holding=True,
                        )
                    )
            await session.commit()

        for retry in range(3):
            async with test_app.state.sessionmaker() as session:
                created = await etl.sync_wallet_links_and_top_wallets(session)
                await session.commit()
                link = (await session.execute(select(WalletLink))).scalar_one()
                assert link.shared_tokens_count == shared_tokens
                assert link.similarity_score == float(shared_tokens)
                assert created == (1 if shared_tokens == 1 and retry == 0 else 0)
                clusters = await etl.get_insider_clusters(session)
                assert len(clusters) == (1 if shared_tokens == 3 else 0)


async def test_wallet_link_refresh_repairs_inflated_supported_pair_without_losing_details(test_app):
    async with test_app.state.sessionmaker() as session:
        token = Token(mint_address=MINT)
        wallets = [Wallet(wallet_address=f"fixture-wallet-{i}") for i in range(2)]
        session.add_all([token, *wallets])
        await session.flush()
        session.add(
            WalletLink(
                wallet_a_id=wallets[0].id,
                wallet_b_id=wallets[1].id,
                shared_tokens_count=99,
                similarity_score=99.0,
                details={"operator_note": "retain fixture annotation"},
            )
        )
        for wallet in wallets:
            session.add(
                WalletTrade(
                    wallet_id=wallet.id,
                    token_id=token.id,
                    buy_timestamp=CREATED_AT,
                    amount_buy=1,
                    amount_sold=0,
                    still_holding=True,
                )
            )
        await session.commit()

    async with test_app.state.sessionmaker() as session:
        assert await etl.sync_wallet_links_and_top_wallets(session) == 0
        await session.commit()
    async with test_app.state.sessionmaker() as session:
        link = (await session.execute(select(WalletLink))).scalar_one()
        assert link.shared_tokens_count == 1
        assert link.similarity_score == 1.0
        assert link.details["operator_note"] == "retain fixture annotation"
        assert await etl.get_insider_clusters(session) == []
