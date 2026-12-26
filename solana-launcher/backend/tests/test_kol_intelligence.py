from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.api.v1 import advanced_intelligence as advanced_api
from app.models.analytics import Wallet
from app.models.kol_intelligence import (
    KOLProfile,
    KOLSourceSync,
    KOLTradeEvent,
    KOLTradeSyncState,
    KOLWalletAttribution,
    KOLWalletEvidence,
    KOLWalletMetric,
)
from app.services.kol_intelligence import build_kol_token_intelligence
from app.services.kol_metrics import refresh_kol_metrics
from app.services.kol_wallet_scores import build_kol_wallet_scores
from sqlalchemy import func, select
from tests.conftest import TEST_BACKEND_API_KEY, TEST_KOL_INTERNAL_KEY

BACKEND_HEADERS = {"X-Backend-API-Key": TEST_BACKEND_API_KEY}
KOL_HEADERS = {"X-KOL-Internal-Key": TEST_KOL_INTERNAL_KEY}
SOL_ADDRESS = "11111111111111111111111111111111"
MINT = "So11111111111111111111111111111111111111112"


def sync_payload(
    *,
    handle: str = "test_kol",
    confidence: float = 100,
    verified: bool = True,
    avatar: str | None = "https://example.com/avatar.png",
    telegram: str | None = "https://t.me/test_kol",
    source: str = "Next.ID",
    wallet_confidence: float = 100,
    metrics: dict | None = None,
) -> dict:
    profile: dict = {
        "handle": handle,
        "name": "Test KOL",
        "twitterUrl": f"https://x.com/{handle}",
        "confidence": confidence,
        "verified": verified,
        "sources": [source],
        "wallets": [
            {
                "address": SOL_ADDRESS,
                "chain": "solana",
                "confidence": wallet_confidence,
                "verified": verified,
                "evidence": [
                    {
                        "source": source,
                        "kind": "signed_proof" if verified else "curated_label",
                        "confidence": wallet_confidence,
                        "verified": verified,
                        "detail": f"{source} test evidence",
                        "url": "https://next.id/"
                        if source == "Next.ID"
                        else "https://example.com/",
                    }
                ],
                "metrics": metrics or {},
            }
        ],
    }
    if avatar is not None:
        profile["avatar"] = avatar
    if telegram is not None:
        profile["telegramUrl"] = telegram
    return {
        "items": [profile],
        "sourceStatus": [{"source": source, "ok": True, "detail": "test"}],
    }


@pytest.mark.asyncio
async def test_kol_sync_requires_backend_key(client):
    response = await client.post("/api/v1/kols/sync", json={"items": [], "sourceStatus": []})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_internal_sync_requires_scoped_key(client):
    response = await client.post(
        "/api/v1/kols/internal/sync",
        json={"items": [], "sourceStatus": []},
    )
    assert response.status_code == 401

    accepted = await client.post(
        "/api/v1/kols/internal/sync",
        json={"items": [], "sourceStatus": []},
        headers=KOL_HEADERS,
    )
    assert accepted.status_code == 200, accepted.text


@pytest.mark.asyncio
async def test_kol_sync_is_db_idempotent_and_timeframe_specific(client, test_app):
    payload = sync_payload(
        metrics={
            "pnl1dSol": 0.5,
            "wins1d": 1,
            "losses1d": 1,
            "winRate1d": 50,
            "pnl7dSol": 1.25,
            "wins7d": 3,
            "losses7d": 1,
            "winRate7d": 75,
            "pnl30dSol": 4.5,
            "wins30d": 8,
            "losses30d": 2,
            "winRate30d": 80,
        }
    )

    first = await client.post("/api/v1/kols/sync", json=payload, headers=BACKEND_HEADERS)
    second = await client.post("/api/v1/kols/sync", json=payload, headers=BACKEND_HEADERS)

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text

    async with test_app.state.sessionmaker() as session:
        assert (await session.execute(select(func.count(KOLProfile.id)))).scalar_one() == 1
        assert (
            await session.execute(select(func.count(KOLWalletAttribution.id)))
        ).scalar_one() == 1
        assert (await session.execute(select(func.count(KOLWalletEvidence.id)))).scalar_one() == 1
        metrics = list(
            (
                await session.execute(
                    select(KOLWalletMetric)
                    .where(KOLWalletMetric.source == "resolver")
                    .order_by(KOLWalletMetric.timeframe_days.asc())
                )
            )
            .scalars()
            .all()
        )
        assert [(row.timeframe_days, row.wins, row.losses, row.win_rate) for row in metrics] == [
            (1, 1, 1, 50),
            (7, 3, 1, 75),
            (30, 8, 2, 80),
        ]
        source = (
            await session.execute(select(KOLSourceSync).where(KOLSourceSync.source == "Next.ID"))
        ).scalar_one()
        assert source.records_seen == 1


@pytest.mark.asyncio
async def test_partial_sync_preserves_verified_profile_data(client, test_app):
    strong = sync_payload(confidence=100, verified=True)
    weak = sync_payload(
        confidence=30,
        verified=False,
        avatar=None,
        telegram=None,
        source="KOL Quest / KolScan",
        wallet_confidence=70,
    )

    assert (
        await client.post("/api/v1/kols/sync", json=strong, headers=BACKEND_HEADERS)
    ).status_code == 200
    assert (
        await client.post("/api/v1/kols/sync", json=weak, headers=BACKEND_HEADERS)
    ).status_code == 200

    async with test_app.state.sessionmaker() as session:
        profile = (await session.execute(select(KOLProfile))).scalar_one()
        attribution = (await session.execute(select(KOLWalletAttribution))).scalar_one()
        assert profile.avatar_url == "https://example.com/avatar.png"
        assert profile.telegram_url == "https://t.me/test_kol"
        assert profile.confidence == 100
        assert profile.verified is True
        assert attribution.confidence == 100
        assert attribution.verified is True
        assert set((profile.source_meta or {}).get("sources", [])) == {
            "Next.ID",
            "KOL Quest / KolScan",
        }
        assert attribution.source_count == 2


@pytest.mark.asyncio
async def test_sync_rejects_invalid_wallet_addresses(client, test_app):
    payload = {
        "items": [
            {
                "handle": "invalid_wallet",
                "confidence": 90,
                "wallets": [
                    {"address": "not-solana", "chain": "solana", "confidence": 90},
                    {"address": "0x1234", "chain": "ethereum", "confidence": 90},
                ],
            }
        ],
        "sourceStatus": [],
    }
    response = await client.post("/api/v1/kols/sync", json=payload, headers=BACKEND_HEADERS)
    assert response.status_code == 200, response.text
    async with test_app.state.sessionmaker() as session:
        assert (
            await session.execute(select(func.count(KOLWalletAttribution.id)))
        ).scalar_one() == 0


@pytest.mark.asyncio
async def test_shared_wallet_event_is_counted_once(client, test_app):
    strong = sync_payload(handle="strong_kol", confidence=100, verified=True)
    weak = sync_payload(
        handle="weak_kol",
        confidence=70,
        verified=False,
        source="KOL Quest / KolScan",
        wallet_confidence=70,
    )
    assert (
        await client.post("/api/v1/kols/sync", json=strong, headers=BACKEND_HEADERS)
    ).status_code == 200
    assert (
        await client.post("/api/v1/kols/sync", json=weak, headers=BACKEND_HEADERS)
    ).status_code == 200

    async with test_app.state.sessionmaker() as session:
        wallet = (
            await session.execute(select(Wallet).where(Wallet.wallet_address == SOL_ADDRESS))
        ).scalar_one()
        session.add(
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet.wallet_address,
                tx_signature="shared-wallet-event-signature",
                event_index=1,
                side="buy",
                mint_address=MINT,
                token_symbol="SOL",
                token_name="Wrapped SOL",
                amount=10,
                price_usd=2,
                value_usd=20,
                source="test",
                occurred_at=datetime.now(UTC),
            )
        )
        await session.commit()

    response = await client.get(f"/api/v1/kols/internal/token/{MINT}", headers=KOL_HEADERS)
    assert response.status_code == 200, response.text
    one_hour = response.json()["windows"]["1h"]
    assert one_hour["buyers"] == 1
    assert one_hour["gross_buy_value_usd"] == 20.0
    assert one_hour["net_flow_usd"] == 20.0
    assert one_hour["handles"] == ["strong_kol"]

    feed = await client.get("/api/v1/kols/internal/live-trades?limit=20", headers=KOL_HEADERS)
    assert feed.status_code == 200, feed.text
    assert len(feed.json()["items"]) == 1
    assert feed.json()["items"][0]["eventId"].startswith("kol-event:")
    assert feed.json()["items"][0]["side"] == "buy"
    assert feed.json()["items"][0]["handle"] == "strong_kol"


@pytest.mark.asyncio
async def test_refresh_clears_stale_internal_event_metric(client, test_app):
    assert (
        await client.post(
            "/api/v1/kols/sync",
            json=sync_payload(metrics={}),
            headers=BACKEND_HEADERS,
        )
    ).status_code == 200

    async with test_app.state.sessionmaker() as session:
        attribution = (await session.execute(select(KOLWalletAttribution))).scalar_one()
        stale = KOLWalletMetric(
            wallet_id=attribution.id,
            timeframe_days=1,
            source="internal_kol_events",
            realized_pnl_usd=123,
            win_rate=100,
            wins=4,
            losses=0,
            volume_usd=500,
            trade_count=4,
            calculated_at=datetime.now(UTC),
        )
        session.add(stale)
        await session.commit()

        result = await refresh_kol_metrics(session)
        await session.commit()
        assert result["wallets"] == 1
        refreshed = (
            await session.execute(
                select(KOLWalletMetric).where(
                    KOLWalletMetric.wallet_id == attribution.id,
                    KOLWalletMetric.timeframe_days == 1,
                    KOLWalletMetric.source == "internal_kol_events",
                )
            )
        ).scalar_one()
        assert refreshed.realized_pnl_usd is None
        assert refreshed.win_rate is None
        assert refreshed.wins is None
        assert refreshed.losses is None
        assert refreshed.volume_usd is None
        assert refreshed.trade_count == 0
        assert refreshed.last_trade_at is None


@pytest.mark.asyncio
async def test_advanced_kol_enrichment_fails_open(monkeypatch, test_app):
    async def boom(*_args, **_kwargs):
        raise RuntimeError("kol tables unavailable")

    monkeypatch.setattr(advanced_api, "build_kol_token_intelligence", boom)
    async with test_app.state.sessionmaker() as session:
        result = await advanced_api._safe_kol_intelligence(session, MINT)
        assert result["status"] == "unavailable"
        assert result["ownership_claim"] is False
        # The savepoint absorbs the optional enrichment failure and leaves the
        # surrounding session usable by the base Advanced Intelligence flow.
        assert (await session.execute(select(func.count(KOLProfile.id)))).scalar_one() == 0



@pytest.mark.asyncio
async def test_token_intelligence_uses_point_in_time_unique_identities_and_requires_valued_flow(
    test_app,
):
    now = datetime.now(UTC)
    handles = ["Alpha", "@alpha", "Beta", "Gamma", "Delta"]
    mint = "PointInTimeMint111111111111111111111111111111"

    async with test_app.state.sessionmaker() as session:
        for index, handle in enumerate(handles):
            wallet_address = f"point-in-time-wallet-{index}"
            wallet = Wallet(
                wallet_address=wallet_address,
                first_seen_date=now - timedelta(days=2),
                tags=["kol"],
            )
            profile = KOLProfile(
                twitter_handle=handle,
                confidence=95,
                verified=True,
            )
            session.add_all([wallet, profile])
            await session.flush()
            attribution = KOLWalletAttribution(
                kol_id=profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet_address,
                chain="solana",
                confidence=95,
                verified=True,
                source_count=1,
                first_seen_at=now - timedelta(minutes=20),
                last_seen_at=now,
            )
            session.add(attribution)
            session.add(
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=wallet_address,
                    tx_signature=f"point-in-time-signature-{index}",
                    event_index=1,
                    side="buy",
                    mint_address=mint,
                    amount=10,
                    price_usd=None,
                    value_usd=None,
                    source="test",
                    occurred_at=(
                        now - timedelta(minutes=30)
                        if index == 4
                        else now - timedelta(minutes=10)
                    ),
                )
            )

        await session.commit()
        result = await build_kol_token_intelligence(session, mint)

    one_hour = result["windows"]["1h"]
    # The last wallet's event predates attribution and must not be backfilled
    # into the current KOL identity. Alpha and @alpha are one X identity.
    assert one_hour["buyers"] == 3
    assert one_hour["handles"] == ["Alpha", "Beta", "Gamma"]
    assert len(result["actors"]) == 3
    # Three apparent buyers without reliable USD valuation are not enough to
    # claim directional accumulation.
    assert one_hour["net_flow_usd"] is None
    assert result["signal"] == "mixed_kol_activity"
    assert result["ownership_claim"] is False



@pytest.mark.asyncio
async def test_token_intelligence_ignores_non_finite_usd_values(test_app):
    now = datetime.now(UTC)
    mint = "NonFiniteMint111111111111111111111111111111"
    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address="non-finite-value-wallet",
            first_seen_date=now - timedelta(days=1),
            tags=[],
        )
        profile = KOLProfile(twitter_handle="finite_test", confidence=95, verified=True)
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
            first_seen_at=now - timedelta(days=1),
            last_seen_at=now,
        )
        session.add(attribution)
        session.add(
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet.wallet_address,
                tx_signature="non-finite-value-signature",
                event_index=1,
                side="buy",
                mint_address=mint,
                amount=1,
                price_usd=None,
                value_usd=float("inf"),
                source="test",
                occurred_at=now - timedelta(minutes=5),
            )
        )
        await session.commit()
        result = await build_kol_token_intelligence(session, mint)

    one_hour = result["windows"]["1h"]
    assert one_hour["buyers"] == 1
    assert one_hour["net_flow_usd"] is None
    assert one_hour["valuation_coverage"]["buy_events"] == 0
    assert result["signal"] == "mixed_kol_activity"



@pytest.mark.asyncio
async def test_token_intelligence_does_not_serialize_overflowed_usd_totals(test_app):
    now = datetime.now(UTC)
    mint = "OverflowMint1111111111111111111111111111111"
    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address="overflow-total-wallet",
            first_seen_date=now - timedelta(days=1),
            tags=[],
        )
        profile = KOLProfile(twitter_handle="overflow_test", confidence=95, verified=True)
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
            first_seen_at=now - timedelta(days=1),
            last_seen_at=now,
        )
        session.add(attribution)
        for index in range(2):
            session.add(
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=wallet.wallet_address,
                    tx_signature=f"overflow-total-signature-{index}",
                    event_index=1,
                    side="buy",
                    mint_address=mint,
                    amount=1,
                    price_usd=None,
                    value_usd=1e308,
                    source="test",
                    occurred_at=now - timedelta(minutes=5 + index),
                )
            )
        await session.commit()
        result = await build_kol_token_intelligence(session, mint)

    one_hour = result["windows"]["1h"]
    assert one_hour["gross_buy_value_usd"] is None
    assert one_hour["net_flow_usd"] is None
    assert one_hour["valuation_coverage"]["buy_events"] == 2
    assert one_hour["valuation_coverage"]["totals_finite"] is False
    assert result["signal"] == "mixed_kol_activity"



@pytest.mark.asyncio
async def test_wallet_scores_rank_early_entries_and_report_low_sample_consistency(test_app):
    from app.services.kol_wallet_scores import build_kol_wallet_scores

    now = datetime.now(UTC)
    mint = "EarlyEntryScoreMint111111111111111111111111111111"
    wallet_specs = [
        ("early_score_wallet", "early_score_kol", 60, 2.0),
        ("middle_score_wallet", "middle_score_kol", 30, 0.5),
        ("late_score_wallet", "late_score_kol", 10, 0.8),
    ]

    async with test_app.state.sessionmaker() as session:
        for index, (address, handle, minutes_ago, sell_price) in enumerate(wallet_specs):
            wallet = Wallet(
                wallet_address=address,
                first_seen_date=now - timedelta(days=2),
                tags=["kol"],
            )
            profile = KOLProfile(twitter_handle=handle, confidence=95, verified=True)
            session.add_all([wallet, profile])
            await session.flush()
            session.add(
                KOLWalletAttribution(
                    kol_id=profile.id,
                    analytics_wallet_id=wallet.id,
                    address=address,
                    chain="solana",
                    confidence=95,
                    verified=True,
                    source_count=1,
                    first_seen_at=now - timedelta(hours=2),
                    last_seen_at=now,
                )
            )
            session.add(
                KOLTradeSyncState(
                    analytics_wallet_id=wallet.id,
                    status="complete",
                    backfill_complete=True,
                    events_seen=2,
                )
            )
            buy_at = now - timedelta(minutes=minutes_ago)
            session.add(
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=address,
                    tx_signature=f"early-entry-tied-{index}",
                    event_index=1,
                    side="buy",
                    mint_address="TiedEntryMint1111111111111111111111111111111",
                    amount=1,
                    price_usd=1.0,
                    value_usd=1.0,
                    source="test",
                    occurred_at=now - timedelta(minutes=20),
                )
            )
            session.add_all(
                [
                    KOLTradeEvent(
                        analytics_wallet_id=wallet.id,
                        chain="solana",
                        address=address,
                        tx_signature=f"early-entry-buy-{index}",
                        event_index=1,
                        side="buy",
                        mint_address=mint,
                        amount=1,
                        price_usd=1.0,
                        value_usd=1.0,
                        source="test",
                        occurred_at=buy_at,
                    ),
                    KOLTradeEvent(
                        analytics_wallet_id=wallet.id,
                        chain="solana",
                        address=address,
                        tx_signature=f"early-entry-sell-{index}",
                        event_index=1,
                        side="sell",
                        mint_address=mint,
                        amount=1,
                        price_usd=sell_price,
                        value_usd=sell_price,
                        source="test",
                        occurred_at=now - timedelta(minutes=2 + index),
                    ),
                ]
            )
        first_wallet = (
            await session.execute(
                select(Wallet).where(Wallet.wallet_address == "early_score_wallet")
            )
        ).scalar_one()
        duplicate_profile = KOLProfile(
            twitter_handle="duplicate_score_kol",
            confidence=99,
            verified=True,
        )
        session.add(duplicate_profile)
        await session.flush()
        session.add(
            KOLWalletAttribution(
                kol_id=duplicate_profile.id,
                analytics_wallet_id=first_wallet.id,
                address=first_wallet.wallet_address,
                chain="solana",
                confidence=99,
                verified=True,
                source_count=1,
                first_seen_at=now - timedelta(minutes=15),
                last_seen_at=now,
            )
        )
        session.add(
            KOLTradeEvent(
                analytics_wallet_id=first_wallet.id,
                chain="solana",
                address=first_wallet.wallet_address,
                tx_signature="duplicate-wallet-later-buy",
                event_index=1,
                side="buy",
                mint_address="TiedEntryMint1111111111111111111111111111111",
                amount=1,
                price_usd=1.0,
                value_usd=1.0,
                source="test",
                occurred_at=now - timedelta(minutes=10),
            )
        )
        await session.commit()
        result = await build_kol_wallet_scores(session, lookback_days=90)
        filtered = await build_kol_wallet_scores(
            session,
            lookback_days=90,
            handle="early_score_kol",
        )

    by_handle = {item["handle"]: item for item in result["items"]}
    assert result["status"] == "ok"
    assert result["coverage"]["eligibleUniqueEvents"] == 10
    assert by_handle["early_score_kol"]["earlyEntryScore"] == 75.0
    assert by_handle["middle_score_kol"]["earlyEntryScore"] == 50.0
    assert by_handle["late_score_kol"]["earlyEntryScore"] == 25.0
    assert by_handle["duplicate_score_kol"]["earlyEntrySampleMints"] == 0
    assert all(
        item["earlyEntrySampleMints"] == 2
        for item in result["items"]
        if item["handle"] != "duplicate_score_kol"
    )
    assert all(item["consistencySampleTrades"] == 1 for item in result["items"])
    assert all(item["sampleConfidence"] == "low" for item in result["items"])
    assert by_handle["early_score_kol"]["consistencyScore"] == 10.0
    assert by_handle["middle_score_kol"]["consistencyScore"] == 0.0
    assert by_handle["late_score_kol"]["consistencyScore"] == 0.0
    assert result["methodology"]["ownershipClaim"] is False
    assert len(filtered["items"]) == 1
    assert filtered["items"][0]["earlyEntryScore"] == 75.0



@pytest.mark.asyncio
async def test_wallet_consistency_is_withheld_until_full_trade_backfill(test_app):
    from app.services.kol_wallet_scores import build_kol_wallet_scores

    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address="incomplete_backfill_wallet",
            first_seen_date=now - timedelta(days=2),
            tags=["kol"],
        )
        profile = KOLProfile(twitter_handle="incomplete_backfill_kol", confidence=95)
        session.add_all([wallet, profile])
        await session.flush()
        session.add(
            KOLWalletAttribution(
                kol_id=profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet.wallet_address,
                chain="solana",
                confidence=95,
                verified=True,
                source_count=1,
                first_seen_at=now - timedelta(days=2),
                last_seen_at=now,
            )
        )
        session.add_all(
            [
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=wallet.wallet_address,
                    tx_signature="incomplete-history-buy",
                    event_index=1,
                    side="buy",
                    mint_address="IncompleteHistoryMint111111111111111111111111",
                    amount=1,
                    price_usd=1,
                    value_usd=1,
                    source="test",
                    occurred_at=now - timedelta(minutes=10),
                ),
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=wallet.wallet_address,
                    tx_signature="incomplete-history-sell",
                    event_index=1,
                    side="sell",
                    mint_address="IncompleteHistoryMint111111111111111111111111",
                    amount=1,
                    price_usd=2,
                    value_usd=2,
                    source="test",
                    occurred_at=now - timedelta(minutes=5),
                ),
            ]
        )
        await session.commit()
        result = await build_kol_wallet_scores(session)

    item = result["items"][0]
    assert item["historyComplete"] is False
    assert item["consistencyScore"] is None
    assert item["consistencySampleTrades"] == 0
    assert result["coverage"]["walletsWithCompleteBackfill"] == 0


@pytest.mark.asyncio
async def test_partial_usd_valuation_cannot_create_directional_accumulation(test_app):
    now = datetime.now(UTC)
    mint = "PartialValuationMint111111111111111111111111111111"
    wallet_specs = [
        ("partial-value-wallet-a", "partial_value_a", 100.0),
        ("partial-value-wallet-b", "partial_value_b", 50.0),
        ("partial-value-wallet-c", "partial_value_c", None),
    ]

    async with test_app.state.sessionmaker() as session:
        for index, (address, handle, value_usd) in enumerate(wallet_specs):
            wallet = Wallet(
                wallet_address=address,
                first_seen_date=now - timedelta(days=1),
                tags=["kol"],
            )
            profile = KOLProfile(twitter_handle=handle, confidence=95, verified=True)
            session.add_all([wallet, profile])
            await session.flush()
            session.add(
                KOLWalletAttribution(
                    kol_id=profile.id,
                    analytics_wallet_id=wallet.id,
                    address=address,
                    chain="solana",
                    confidence=95,
                    verified=True,
                    source_count=1,
                    first_seen_at=now - timedelta(days=1),
                    last_seen_at=now,
                )
            )
            session.add(
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=address,
                    tx_signature=f"partial-valuation-signature-{index}",
                    event_index=1,
                    side="buy",
                    mint_address=mint,
                    amount=1,
                    price_usd=None,
                    value_usd=value_usd,
                    source="test",
                    occurred_at=now - timedelta(minutes=5 + index),
                )
            )

        await session.commit()
        result = await build_kol_token_intelligence(session, mint)

    one_hour = result["windows"]["1h"]
    assert one_hour["buyers"] == 3
    assert one_hour["valuation_coverage"]["buy_events"] == 2
    assert one_hour["valuation_coverage"]["event_count"] == 3
    assert one_hour["valuation_coverage"]["buy_event_count"] == 3
    assert one_hour["valuation_coverage"]["unvalued_buy_events"] == 1
    assert one_hour["valuation_coverage"]["complete"] is False
    assert one_hour["gross_buy_value_usd"] is None
    assert one_hour["net_flow_usd"] is None
    assert result["signal"] == "mixed_kol_activity"


@pytest.mark.asyncio
async def test_wallet_metrics_keep_pre_attribution_buys_only_for_fifo_basis(test_app):
    now = datetime.now(UTC)
    wallet_address = "pre-attribution-metric-wallet"
    mint = "PreAttributionMetricMint111111111111111111111111111111"

    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address=wallet_address,
            first_seen_date=now - timedelta(days=3),
            tags=["kol"],
        )
        profile = KOLProfile(twitter_handle="post_attribution_kol", confidence=95, verified=True)
        session.add_all([wallet, profile])
        await session.flush()
        attribution = KOLWalletAttribution(
            kol_id=profile.id,
            analytics_wallet_id=wallet.id,
            address=wallet_address,
            chain="solana",
            confidence=95,
            verified=True,
            source_count=1,
            first_seen_at=now - timedelta(days=1),
            last_seen_at=now,
        )
        session.add(attribution)
        session.add_all([
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet_address,
                tx_signature="pre-attribution-buy",
                event_index=1,
                side="buy",
                mint_address=mint,
                amount=10,
                price_usd=1.0,
                value_usd=10.0,
                source="test",
                occurred_at=now - timedelta(days=2),
            ),
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet_address,
                tx_signature="post-attribution-sell",
                event_index=1,
                side="sell",
                mint_address=mint,
                amount=10,
                price_usd=2.0,
                value_usd=20.0,
                source="test",
                occurred_at=now - timedelta(hours=12),
            ),
        ])
        await session.commit()

        await refresh_kol_metrics(session)
        await session.commit()

        metric = (
            await session.execute(
                select(KOLWalletMetric).where(
                    KOLWalletMetric.wallet_id == attribution.id,
                    KOLWalletMetric.timeframe_days == 7,
                    KOLWalletMetric.source == "internal_kol_events",
                )
            )
        ).scalar_one()

    # The earlier buy remains in the FIFO ledger so the post-attribution sell
    # has a valid $10 cost basis, but it is not counted as KOL activity.
    assert metric.realized_pnl_usd == 10.0
    assert metric.trade_count == 1
    assert metric.volume_usd == 20.0
    assert metric.raw_payload["event_count"] == 1
    assert metric.raw_payload["history_event_count"] == 2


@pytest.mark.asyncio
async def test_wallet_scores_disclose_stale_incremental_sync_after_complete_backfill(test_app):
    now = datetime.now(UTC)
    wallet_address = "stale-sync-score-wallet"
    mint = "StaleSyncScoreMint111111111111111111111111111111"

    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address=wallet_address,
            first_seen_date=now - timedelta(days=5),
            tags=["kol"],
        )
        profile = KOLProfile(twitter_handle="stale_sync_kol", confidence=95, verified=True)
        session.add_all([wallet, profile])
        await session.flush()
        attribution = KOLWalletAttribution(
            kol_id=profile.id,
            analytics_wallet_id=wallet.id,
            address=wallet_address,
            chain="solana",
            confidence=95,
            verified=True,
            source_count=1,
            first_seen_at=now - timedelta(days=4),
            last_seen_at=now,
        )
        session.add(attribution)
        session.add(
            KOLTradeSyncState(
                analytics_wallet_id=wallet.id,
                source="solana_tracker",
                status="error",
                backfill_complete=True,
                last_success_at=now - timedelta(days=3),
                last_attempt_at=now - timedelta(hours=1),
                last_error_at=now - timedelta(hours=1),
            )
        )
        session.add(
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet_address,
                tx_signature="stale-sync-recent-event",
                event_index=1,
                side="buy",
                mint_address=mint,
                amount=1,
                price_usd=1.0,
                value_usd=1.0,
                source="test",
                occurred_at=now - timedelta(hours=2),
            )
        )
        await session.commit()

        result = await build_kol_wallet_scores(session, lookback_days=7, handle="stale_sync_kol")

    item = result["items"][0]
    assert item["historyComplete"] is True
    assert item["lastSyncStatus"] == "error"
    assert item["lastSuccessfulSyncAt"] is not None
    assert datetime.fromisoformat(item["lastSuccessfulSyncAt"]) < now - timedelta(days=2)


@pytest.mark.asyncio
async def test_future_dated_trade_is_not_counted_as_recent_kol_flow(test_app):
    now = datetime.now(UTC)
    wallet_address = "future-dated-kol-wallet"
    mint = "FutureDatedKOLMint111111111111111111111111111111"

    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address=wallet_address,
            first_seen_date=now - timedelta(days=1),
            tags=["kol"],
        )
        profile = KOLProfile(twitter_handle="future_dated_kol", confidence=95, verified=True)
        session.add_all([wallet, profile])
        await session.flush()
        session.add_all([
            KOLWalletAttribution(
                kol_id=profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet_address,
                chain="solana",
                confidence=95,
                verified=True,
                source_count=1,
                first_seen_at=now - timedelta(days=1),
                last_seen_at=now,
            ),
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet_address,
                tx_signature="future-dated-kol-event",
                event_index=1,
                side="buy",
                mint_address=mint,
                amount=1,
                price_usd=1.0,
                value_usd=100.0,
                source="test",
                occurred_at=now + timedelta(minutes=10),
            ),
        ])
        await session.commit()

        result = await build_kol_token_intelligence(session, mint)

    assert result["status"] == "no_local_trade_history"
    assert result["windows"] == {}


@pytest.mark.asyncio
async def test_token_intelligence_actors_are_limited_to_recent_seven_day_activity(test_app):
    now = datetime.now(UTC)
    mint = "RecentActorsOnlyMint111111111111111111111111111111"
    specs = [
        ("inactive-kol-wallet", "inactive_kol", now - timedelta(days=8)),
        ("recent-kol-wallet", "recent_kol", now - timedelta(minutes=30)),
    ]

    async with test_app.state.sessionmaker() as session:
        for index, (address, handle, occurred_at) in enumerate(specs):
            wallet = Wallet(
                wallet_address=address,
                first_seen_date=now - timedelta(days=30),
                tags=["kol"],
            )
            profile = KOLProfile(twitter_handle=handle, confidence=95, verified=True)
            session.add_all([wallet, profile])
            await session.flush()
            session.add_all([
                KOLWalletAttribution(
                    kol_id=profile.id,
                    analytics_wallet_id=wallet.id,
                    address=address,
                    chain="solana",
                    confidence=95,
                    verified=True,
                    source_count=1,
                    first_seen_at=now - timedelta(days=30),
                    last_seen_at=now,
                ),
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=address,
                    tx_signature=f"recent-actors-signature-{index}",
                    event_index=1,
                    side="buy",
                    mint_address=mint,
                    amount=1,
                    price_usd=1.0,
                    value_usd=100.0,
                    source="test",
                    occurred_at=occurred_at,
                ),
            ])
        await session.commit()
        result = await build_kol_token_intelligence(session, mint)

    assert [actor["handle"] for actor in result["actors"]] == ["recent_kol"]
    assert result["windows"]["7d"]["buyers"] == 1


@pytest.mark.asyncio
async def test_old_local_token_history_is_not_mislabeled_as_recent_activity(test_app):
    now = datetime.now(UTC)
    wallet_address = "old-token-history-wallet"
    mint = "OldTokenHistoryMint111111111111111111111111111111"

    async with test_app.state.sessionmaker() as session:
        wallet = Wallet(
            wallet_address=wallet_address,
            first_seen_date=now - timedelta(days=30),
            tags=["kol"],
        )
        profile = KOLProfile(twitter_handle="old_history_kol", confidence=95, verified=True)
        session.add_all([wallet, profile])
        await session.flush()
        session.add_all([
            KOLWalletAttribution(
                kol_id=profile.id,
                analytics_wallet_id=wallet.id,
                address=wallet_address,
                chain="solana",
                confidence=95,
                verified=True,
                source_count=1,
                first_seen_at=now - timedelta(days=30),
                last_seen_at=now - timedelta(days=8),
            ),
            KOLTradeEvent(
                analytics_wallet_id=wallet.id,
                chain="solana",
                address=wallet_address,
                tx_signature="old-token-history-signature",
                event_index=1,
                side="buy",
                mint_address=mint,
                amount=1,
                price_usd=1.0,
                value_usd=100.0,
                source="test",
                occurred_at=now - timedelta(days=8),
            ),
        ])
        await session.commit()
        result = await build_kol_token_intelligence(session, mint)

    assert result["status"] == "no_recent_local_trade_history"
    assert result["historical_event_count"] == 1
