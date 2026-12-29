"""Isolated image-only HTTP fixture for the Telegram dossier; no startup jobs or external data."""
from __future__ import annotations

import asyncio
import hashlib
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

os.environ["ENVIRONMENT"] = "test"
os.environ["DATABASE_URL"] = "sqlite+aiosqlite://"
os.environ["SECRET_KEY"] = os.environ.pop("TG_DOSSIER_CANARY_KEY")
os.environ["TG_AUTOSTART"] = "false"
os.environ["TG_PUBLIC_WEB_ENABLED"] = "false"
os.environ["TG_DATASET_IMPORT_ENABLED"] = "false"
os.environ["TG_DATASET_SYNC_ENABLED"] = "false"

import uvicorn
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.db.base import Base
from app.main import create_app
from app.models.social_intelligence import (
    SocialEvent,
    TelegramCall,
    TelegramChannel,
    TelegramMessage,
    TelegramTokenMention,
)
from app.models.user import User

ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
ACTIVE = "00000000-0000-4000-8000-000000000101"
EXPIRED = "00000000-0000-4000-8000-000000000102"
DB = Path("/tmp/telegram-dossier-fixture.sqlite3")


def mint(i: int) -> str:
    n = int.from_bytes(bytes([i]) + bytes(31), "big")
    out = ""
    while n:
        n, index = divmod(n, 58)
        out = ALPHABET[index] + out
    return out


TARGET = mint(21)


async def add_post(db, channel, token, at, message_id, measured=False):
    message = TelegramMessage(
        channel_id=channel.id, telegram_message_id=message_id, published_at=at,
        text=f"{token} AI technology signal example", raw={"collector": "public_web"},
    )
    db.add(message)
    await db.flush()
    mention = TelegramTokenMention(
        message_id=message.id, channel_id=channel.id, mint_address=token, first_seen_at=at,
        source_url=f"https://t.me/{channel.username}/{message_id}", is_explicit_call=True,
    )
    db.add(mention)
    await db.flush()
    target = at + timedelta(hours=24)
    db.add(TelegramCall(
        mention_id=mention.id, channel_id=channel.id, message_id=message.id,
        mint_address=token, called_at=at, is_explicit_call=True, call_price_usd=10,
        call_market_cap_usd=25_000, roi_multiple=2.5 if measured else None,
        outcome="win" if measured else "pending",
        evaluated_at=at + timedelta(hours=72) if measured else None,
        meta={
            "collector": "public_web", "evaluation_window_hours": 72, "observed_hours": 72,
            "final_to_peak": .8, "loss_requires_full_horizon": True, "causal_call_baseline": True,
            "outcome_windows_version": 2, "outcome_windows_updated_at": target.isoformat(),
            "outcome_windows": {
                "24h": {"complete": True, "minutes": 1440, "target_at": target.isoformat(),
                        "observed_at": target.isoformat(), "samples": 10, "baseline_kind": "price",
                        "close_price_usd": 20, "close_multiple": 2, "peak_multiple": 2.5}
            },
        } if measured else {"collector": "public_web"},
    ))
    await db.flush()


async def seed():
    if DB.exists():
        raise RuntimeError("Fresh temporary fixture required")
    engine = create_async_engine(f"sqlite+aiosqlite:///{DB}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        maker = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        current = now - timedelta(days=1)
        async with maker() as db:
            db.add_all([
                User(id=ACTIVE, email="active@fixture.test", is_active=True,
                     subscription_expires_at=now + timedelta(days=1)),
                User(id=EXPIRED, email="expired@fixture.test", is_active=True,
                     subscription_expires_at=now - timedelta(days=1)),
            ])
            public = TelegramChannel(
                telegram_id=-101, username="fixturealpha", title="Fixture public channel",
                entity_type="channel", meta={"public_web": True},
            )
            private = TelegramChannel(
                telegram_id=101, username="fixtureprivate", title="Fixture private group",
                entity_type="group", meta={"public_web": True},
            )
            reused = TelegramChannel(
                telegram_id=-202, username="fixtureevent", title="Fixture reused handle",
                entity_type="channel", meta={"public_web": True},
            )
            db.add_all([public, private, reused])
            await db.flush()
            await add_post(db, public, TARGET, current, 1)
            await add_post(db, private, TARGET, current, 1)
            await add_post(db, reused, mint(15), current-timedelta(days=8), 223, True)
            for i in range(1, 7):
                await add_post(db, public, mint(i), current-timedelta(days=i+5), 100+i, True)
            await add_post(db, public, TARGET, current+timedelta(minutes=1), 999)
            db.add(SocialEvent(
                platform="telegram", event_type="token_mention", external_id="fixture:77",
                source_handle="fixtureevent", source_url="https://t.me/fixtureevent/77",
                mint_address=TARGET, text=f"{TARGET} public evidence",
                occurred_at=current+timedelta(minutes=3),
                payload={"origin": "bounded_public_mtproto_verified"}, metrics={},
            ))
            await db.commit()
    finally:
        await engine.dispose()


async def main():
    await seed()
    before = hashlib.sha256(DB.read_bytes()).hexdigest()
    Path("/tmp/telegram-dossier-before.sha256").write_text(before, encoding="ascii")
    readonly = f"sqlite+aiosqlite:///file:{DB}?mode=ro&uri=true"
    engine = create_async_engine(readonly)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        settings = Settings(database_url=readonly, environment="test", debug=False)
        app = create_app(settings=settings, engine=engine, sessionmaker=maker)
        server = uvicorn.Server(uvicorn.Config(
            app, host="0.0.0.0", port=8000, lifespan="off", access_log=False,
        ))
        await server.serve()
    finally:
        await engine.dispose()
        assert hashlib.sha256(DB.read_bytes()).hexdigest() == before, "fixture DB mutated"
        print("PASS immutable SQLite archive, real backend runtime, no startup tasks", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
