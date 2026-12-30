from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.models.analytics import Token, Wallet, WalletLink, WalletTrade
from app.services.etl import run_full_collection, sync_wallet_links_and_top_wallets
from sqlalchemy import delete, select


def _trade(wallet_id: int, token_id: int, timestamp: datetime) -> WalletTrade:
    return WalletTrade(
        wallet_id=wallet_id,
        token_id=token_id,
        buy_timestamp=timestamp,
        amount_buy=1.0,
        amount_sold=0.0,
        still_holding=True,
    )


@pytest.mark.asyncio
async def test_wallet_link_refresh_is_idempotent_and_counts_distinct_shared_tokens(test_app):
    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        wallet_a = Wallet(wallet_address="wallet-link-a", first_seen_date=now, tags=[])
        wallet_b = Wallet(wallet_address="wallet-link-b", first_seen_date=now, tags=[])
        session.add_all([wallet_a, wallet_b])
        await session.flush()

        token_a = Token(mint_address="wallet-link-token-a", name="A", symbol="A")
        token_b = Token(mint_address="wallet-link-token-b", name="B", symbol="B")
        token_c = Token(mint_address="wallet-link-token-c", name="C", symbol="C")
        session.add_all([token_a, token_b, token_c])
        await session.flush()

        session.add_all(
            [
                _trade(wallet_a.id, token_a.id, now - timedelta(minutes=10)),
                _trade(wallet_b.id, token_a.id, now - timedelta(minutes=5)),
                # Repeated trades in the same token must not inflate the pair count.
                _trade(wallet_a.id, token_a.id, now - timedelta(minutes=2)),
                _trade(wallet_a.id, token_b.id, now - timedelta(minutes=4)),
                _trade(wallet_b.id, token_b.id, now - timedelta(minutes=3)),
            ]
        )
        await session.flush()

        first_created = await sync_wallet_links_and_top_wallets(session)
        link = (
            await session.execute(
                select(WalletLink).where(
                    WalletLink.wallet_a_id == wallet_a.id,
                    WalletLink.wallet_b_id == wallet_b.id,
                )
            )
        ).scalar_one()
        assert first_created == 1
        assert link.shared_tokens_count == 2
        assert link.similarity_score == 2.0
        assert link.details["token_ids"] == sorted([token_a.id, token_b.id])
        assert link.wallet_a_id < link.wallet_b_id
        assert link.first_interaction_date.replace(tzinfo=UTC) == now - timedelta(minutes=5)

        second_created = await sync_wallet_links_and_top_wallets(session)
        await session.flush()
        await session.refresh(link)
        assert second_created == 0
        assert link.shared_tokens_count == 2
        assert link.similarity_score == 2.0
        assert link.details["token_ids"] == sorted([token_a.id, token_b.id])

        session.add_all(
            [
                _trade(wallet_a.id, token_c.id, now - timedelta(minutes=1)),
                _trade(wallet_b.id, token_c.id, now),
            ]
        )
        await session.flush()

        third_created = await sync_wallet_links_and_top_wallets(session)
        await session.flush()
        await session.refresh(link)
        assert third_created == 0
        assert link.shared_tokens_count == 3
        assert link.similarity_score == 3.0
        assert link.details["token_ids"] == sorted([token_a.id, token_b.id, token_c.id])


@pytest.mark.asyncio
async def test_wallet_link_refresh_zeros_pairs_without_shared_tokens(test_app):
    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        wallet_a = Wallet(wallet_address="wallet-link-stale-a", first_seen_date=now, tags=[])
        wallet_b = Wallet(wallet_address="wallet-link-stale-b", first_seen_date=now, tags=[])
        session.add_all([wallet_a, wallet_b])
        await session.flush()
        token = Token(mint_address="wallet-link-stale-token", name="S", symbol="S")
        session.add(token)
        await session.flush()
        session.add_all(
            [
                _trade(wallet_a.id, token.id, now - timedelta(minutes=2)),
                _trade(wallet_b.id, token.id, now - timedelta(minutes=1)),
            ]
        )
        await session.flush()

        await sync_wallet_links_and_top_wallets(session)
        link = (
            await session.execute(
                select(WalletLink).where(
                    WalletLink.wallet_a_id == wallet_a.id,
                    WalletLink.wallet_b_id == wallet_b.id,
                )
            )
        ).scalar_one()
        assert link.shared_tokens_count == 1

        await session.execute(
            delete(WalletTrade).where(
                WalletTrade.wallet_id == wallet_a.id,
                WalletTrade.token_id == token.id,
            )
        )
        await session.flush()
        await sync_wallet_links_and_top_wallets(session)
        await session.flush()
        await session.refresh(link)

        assert link.shared_tokens_count == 0
        assert link.similarity_score == 0.0
        assert link.first_interaction_date is None
        assert link.details["token_ids"] == []


@pytest.mark.asyncio
async def test_wallet_link_refresh_repairs_legacy_inflated_values(test_app):
    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        wallet_a = Wallet(wallet_address="wallet-link-legacy-a", first_seen_date=now, tags=[])
        wallet_b = Wallet(wallet_address="wallet-link-legacy-b", first_seen_date=now, tags=[])
        session.add_all([wallet_a, wallet_b])
        await session.flush()
        token_a = Token(mint_address="wallet-link-legacy-token-a", name="A", symbol="A")
        token_b = Token(mint_address="wallet-link-legacy-token-b", name="B", symbol="B")
        session.add_all([token_a, token_b])
        await session.flush()
        session.add_all(
            [
                _trade(wallet_a.id, token_a.id, now - timedelta(minutes=5)),
                _trade(wallet_b.id, token_a.id, now - timedelta(minutes=4)),
                _trade(wallet_a.id, token_b.id, now - timedelta(minutes=3)),
                _trade(wallet_b.id, token_b.id, now - timedelta(minutes=2)),
                WalletLink(
                    wallet_a_id=wallet_a.id,
                    wallet_b_id=wallet_b.id,
                    shared_tokens_count=88,
                    first_interaction_date=now - timedelta(days=1),
                    similarity_score=88.0,
                    details={"legacy": True, "last_token_id": token_b.id},
                ),
            ]
        )
        await session.flush()

        created = await sync_wallet_links_and_top_wallets(session)
        link = (
            await session.execute(
                select(WalletLink).where(
                    WalletLink.wallet_a_id == wallet_a.id,
                    WalletLink.wallet_b_id == wallet_b.id,
                )
            )
        ).scalar_one()

        assert created == 0
        assert link.shared_tokens_count == 2
        assert link.similarity_score == 2.0
        assert link.details["token_ids"] == sorted([token_a.id, token_b.id])
        assert link.first_interaction_date.replace(tzinfo=UTC) == now - timedelta(minutes=4)
        assert link.details["legacy"] is True


@pytest.mark.asyncio
async def test_full_collection_rerun_commits_exact_links_and_rolls_back_failure(
    test_app, monkeypatch
):
    from unittest.mock import AsyncMock

    import app.services.etl as etl

    monkeypatch.setattr(etl, "sync_pumpfun_tokens", AsyncMock(return_value=2))
    monkeypatch.setattr(etl, "sync_metrics_for_active_tokens", AsyncMock(return_value=0))
    now = datetime.now(UTC)
    async with test_app.state.sessionmaker() as session:
        wallets = [
            Wallet(wallet_address="full-a", first_seen_date=now, tags=[]),
            Wallet(wallet_address="full-b", first_seen_date=now, tags=[]),
            Wallet(wallet_address="full-c", first_seen_date=now, tags=[]),
        ]
        token = Token(mint_address="full-token")
        session.add_all([*wallets, token])
        await session.flush()
        # Reverse source ordering exercises canonical pairs.
        session.add_all([_trade(w.id, token.id, now) for w in reversed(wallets)])
        await session.commit()
        assert await run_full_collection(session) == {"tokens": 2, "metrics": 0, "links": 3}
        assert await run_full_collection(session) == {"tokens": 2, "metrics": 0, "links": 0}
    async with test_app.state.sessionmaker() as session:
        links = (await session.scalars(select(WalletLink))).all()
        assert len(links) == 3
        assert all(link.shared_tokens_count == 1 for link in links)
        assert all(link.wallet_a_id < link.wallet_b_id for link in links)
        await session.execute(delete(WalletTrade))
        assert await run_full_collection(session) == {"tokens": 2, "metrics": 0, "links": 0}
        assert all(link.shared_tokens_count == 0 for link in links)

    async def failing_metrics(session, settings):
        session.add(Token(mint_address="must-rollback"))
        await session.flush()
        raise RuntimeError("fixture failure")

    monkeypatch.setattr(etl, "sync_metrics_for_active_tokens", failing_metrics)
    async with test_app.state.sessionmaker() as session:
        with pytest.raises(RuntimeError, match="fixture failure"):
            await run_full_collection(session)
    async with test_app.state.sessionmaker() as session:
        assert (
            await session.scalar(select(Token).where(Token.mint_address == "must-rollback")) is None
        )
