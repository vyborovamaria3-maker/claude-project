"""Preview wallet-link reconciliation without writing derived rows."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.session import create_engine_and_sessionmaker
from app.models.analytics import WalletLink
from app.services.etl import derive_wallet_links, lock_wallet_link_refresh


def _token_ids(details: dict | None) -> list[int] | None:
    value = (details or {}).get("token_ids")
    return value if isinstance(value, list) and all(type(item) is int for item in value) else None


async def _rows(session: AsyncSession) -> dict[str, dict]:
    links = (await session.scalars(select(WalletLink).order_by(WalletLink.id))).all()
    return {
        f"{link.wallet_a_id}:{link.wallet_b_id}": {
            "id": link.id,
            "shared_tokens_count": link.shared_tokens_count,
            "similarity_score": link.similarity_score,
            "first_interaction_date": (
                link.first_interaction_date.isoformat() if link.first_interaction_date else None
            ),
            "token_ids": _token_ids(link.details),
        }
        for link in links
    }


async def preview(session: AsyncSession) -> dict:
    try:
        await lock_wallet_link_refresh(session)
        before = await _rows(session)
        projection = await derive_wallet_links(session)
        after = {}
        for pair, (tokens, first) in projection.items():
            key = f"{pair[0]}:{pair[1]}"
            after[key] = {
                "id": before.get(key, {}).get("id"),
                "shared_tokens_count": len(tokens),
                "similarity_score": float(len(tokens)),
                "first_interaction_date": first.isoformat(),
                "token_ids": tokens,
            }
        for key in before.keys() - after.keys():
            after[key] = {
                "id": before[key]["id"],
                "shared_tokens_count": 0,
                "similarity_score": 0.0,
                "first_interaction_date": None,
                "token_ids": [],
            }
        changes = [
            {"pair": key, "before": before.get(key), "after": after.get(key)}
            for key in sorted(set(before) | set(after))
            if before.get(key) != after.get(key)
        ]
        return {
            "at_utc": datetime.now(UTC).isoformat(),
            "applied": False,
            "changed_pairs": len(changes),
            "changes": changes,
        }
    finally:
        await session.rollback()


async def _run(output: str) -> None:
    engine, factory = create_engine_and_sessionmaker(get_settings())
    try:
        async with factory() as session:
            report = await preview(session)
        # Exclusive creation preserves any existing operator evidence.
        descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(report, handle, indent=2)
            handle.write("\n")
        print(f"Preview recorded {report['changed_pairs']} changed pairs. No changes applied.")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, help="New private JSON report file")
    asyncio.run(_run(parser.parse_args().output))
