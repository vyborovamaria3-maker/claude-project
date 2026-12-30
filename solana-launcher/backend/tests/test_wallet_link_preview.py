from datetime import UTC, datetime

import pytest
from app.cli.wallet_link_preview import preview
from app.models.analytics import Token, Wallet, WalletLink, WalletTrade
from sqlalchemy import select


@pytest.mark.asyncio
async def test_preview_reports_repairs_and_rolls_back_all_changes(test_app):
    async with test_app.state.sessionmaker() as session:
        a = Wallet(wallet_address="preview-a")
        b = Wallet(wallet_address="preview-b")
        token = Token(mint_address="preview-token")
        session.add_all([a, b, token])
        await session.flush()
        pair = (a.id, b.id)
        session.add_all(
            [
                WalletTrade(wallet_id=w.id, token_id=token.id, buy_timestamp=datetime.now(UTC))
                for w in [a, b]
            ]
        )
        session.add(
            WalletLink(
                wallet_a_id=a.id,
                wallet_b_id=b.id,
                shared_tokens_count=88,
                similarity_score=88,
                details={"private_note": "must-not-export", "token_ids": "private-malformed-value"},
            )
        )
        await session.commit()
        report = await preview(session)
        assert report["applied"] is False
        assert report["changed_pairs"] == 1
        assert report["changes"][0]["pair"] == f"{pair[0]}:{pair[1]}"
        assert report["changes"][0]["after"]["shared_tokens_count"] == 1
        assert "must-not-export" not in str(report)
        assert "private-malformed-value" not in str(report)
    async with test_app.state.sessionmaker() as session:
        link = (await session.scalars(select(WalletLink))).one()
        assert link.shared_tokens_count == link.similarity_score == 88
        assert link.details == {
            "private_note": "must-not-export",
            "token_ids": "private-malformed-value",
        }


@pytest.mark.asyncio
async def test_preview_missing_pair_does_not_allocate_a_row(test_app):
    async with test_app.state.sessionmaker() as session:
        a = Wallet(wallet_address="preview-new-a")
        b = Wallet(wallet_address="preview-new-b")
        token = Token(mint_address="preview-new-token")
        session.add_all([a, b, token])
        await session.flush()
        session.add_all(
            [
                WalletTrade(wallet_id=w.id, token_id=token.id, buy_timestamp=datetime.now(UTC))
                for w in [a, b]
            ]
        )
        await session.commit()
        report = await preview(session)
        assert report["changed_pairs"] == 1
        change = report["changes"][0]
        assert change["before"] is None
        assert change["after"]["id"] is None
        assert change["after"]["shared_tokens_count"] == 1
    async with test_app.state.sessionmaker() as session:
        assert (await session.scalars(select(WalletLink))).all() == []
