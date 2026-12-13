from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.models.analytics import Token, Wallet, WalletLink, WalletTrade
from app.models.kol_intelligence import KOLTradeEvent
from app.services.kol_intelligence import (
    _temporal_coactivity_assessment,
    related_wallet_candidates,
)


@pytest.mark.asyncio
async def test_related_wallet_similarity_recomputed_from_unique_trade_tokens(test_app):
    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        source = Wallet(wallet_address="source-wallet", first_seen_date=now, tags=[])
        candidate = Wallet(wallet_address="candidate-wallet", first_seen_date=now, tags=[])
        session.add_all([source, candidate])
        await session.flush()

        token_a = Token(mint_address="mint-a", name="A", symbol="A")
        token_b = Token(mint_address="mint-b", name="B", symbol="B")
        token_c = Token(mint_address="mint-c", name="C", symbol="C")
        session.add_all([token_a, token_b, token_c])
        await session.flush()

        session.add_all(
            [
                WalletTrade(
                    wallet_id=source.id,
                    token_id=token_a.id,
                    buy_timestamp=now,
                    amount_buy=1,
                    amount_sold=0,
                    still_holding=True,
                ),
                WalletTrade(
                    wallet_id=source.id,
                    token_id=token_b.id,
                    buy_timestamp=now,
                    amount_buy=1,
                    amount_sold=0,
                    still_holding=True,
                ),
                WalletTrade(
                    wallet_id=candidate.id,
                    token_id=token_a.id,
                    buy_timestamp=now,
                    amount_buy=1,
                    amount_sold=0,
                    still_holding=True,
                ),
                WalletTrade(
                    wallet_id=candidate.id,
                    token_id=token_c.id,
                    buy_timestamp=now,
                    amount_buy=1,
                    amount_sold=0,
                    still_holding=True,
                ),
                # Simulate the legacy ETL inflation bug. KOL intelligence must not
                # expose this stored count/score as the current similarity.
                WalletLink(
                    wallet_a_id=source.id,
                    wallet_b_id=candidate.id,
                    shared_tokens_count=99,
                    first_interaction_date=now,
                    similarity_score=99.0,
                    details={"legacy": True},
                ),
            ]
        )
        await session.commit()

        result = await related_wallet_candidates(session, source.wallet_address, limit=10)

    assert len(result) == 1
    row = result[0]
    assert row["address"] == candidate.wallet_address
    assert row["shared_tokens_count"] == 1
    assert row["similarity_score"] == pytest.approx(1 / 3, abs=1e-6)
    assert 0 <= row["similarity_score"] <= 1
    assert row["ownership_claim"] is False
    assert row["classification"] == "possible_related_wallet"
    assert row["details"]["stored_shared_tokens_count"] == 99
    assert row["details"]["method"] == "jaccard_unique_token_participation"



@pytest.mark.asyncio
async def test_related_wallets_expose_temporal_coactivity_separately_from_jaccard(test_app):
    now = datetime.now(UTC)
    mint = "temporal-overlap-mint"
    async with test_app.state.sessionmaker() as session:
        source = Wallet(wallet_address="temporal-source", first_seen_date=now, tags=[])
        coordinated = Wallet(wallet_address="temporal-coactive", first_seen_date=now, tags=[])
        unrelated = Wallet(wallet_address="temporal-unrelated", first_seen_date=now, tags=[])
        session.add_all([source, coordinated, unrelated])
        await session.flush()

        for wallet, signature, occurred_at, event_mint in [
            (source, "source-event", now - timedelta(minutes=10), mint),
            (coordinated, "coactive-event", now - timedelta(minutes=5), mint),
            (unrelated, "unrelated-event", now - timedelta(hours=4), mint),
            (source, "source-event-2", now - timedelta(minutes=9), f"{mint}-2"),
            (coordinated, "coactive-event-2", now - timedelta(minutes=4), f"{mint}-2"),
            (unrelated, "unrelated-event-2", now - timedelta(hours=4), f"{mint}-2"),
        ]:
            session.add(
                KOLTradeEvent(
                    analytics_wallet_id=wallet.id,
                    chain="solana",
                    address=wallet.wallet_address,
                    tx_signature=signature,
                    event_index=1,
                    side="buy",
                    mint_address=event_mint,
                    amount=10,
                    price_usd=1,
                    value_usd=10,
                    source="test",
                    occurred_at=occurred_at,
                )
            )
        await session.commit()

        result = await related_wallet_candidates(session, source.wallet_address, limit=10)

    by_address = {row["address"]: row for row in result}
    assert by_address["temporal-coactive"]["similarity_score"] == 1.0
    assert by_address["temporal-coactive"]["co_activity_shared_tokens_30m"] == 2
    assert by_address["temporal-coactive"]["co_activity_min_gap_minutes"] == 5.0
    assert by_address["temporal-coactive"]["co_activity_score"] == 76.0
    assert by_address["temporal-coactive"]["co_activity_level"] == "elevated_temporal_coactivity"
    assert by_address["temporal-coactive"]["temporal_evidence"]["is_ownership_proof"] is False

    assert by_address["temporal-unrelated"]["similarity_score"] == 1.0
    assert by_address["temporal-unrelated"]["co_activity_shared_tokens_30m"] == 0
    assert by_address["temporal-unrelated"]["co_activity_min_gap_minutes"] == 230.0
    assert by_address["temporal-unrelated"]["co_activity_level"] == "low_temporal_coactivity"



def test_temporal_coactivity_score_requires_repeated_mints_for_elevated_label():
    count, ratio, score, level = _temporal_coactivity_assessment(
        2,
        [5.0, 8.0],
        sample_truncated=False,
    )
    assert count == 2
    assert ratio == 1.0
    assert score == 76.0
    assert level == "elevated_temporal_coactivity"


def test_temporal_coactivity_score_is_withheld_when_event_sample_is_truncated():
    count, ratio, score, level = _temporal_coactivity_assessment(
        3,
        [5.0, 8.0, 240.0],
        sample_truncated=True,
    )
    assert count == 2
    assert ratio is None
    assert score is None
    assert level == "insufficient_temporal_coverage"


def test_temporal_coactivity_ignores_invalid_time_gaps():
    count, ratio, score, level = _temporal_coactivity_assessment(
        2,
        [float("nan"), float("inf"), -1.0, 30.0],
        sample_truncated=False,
    )
    assert count == 1
    assert ratio == 0.5
    assert score == 38.0
    assert level == "moderate_temporal_coactivity"
