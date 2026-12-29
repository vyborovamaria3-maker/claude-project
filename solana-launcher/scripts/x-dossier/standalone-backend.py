"""Offline installed-image X dossier + #402 generation canary, synthetic data only."""
from __future__ import annotations

import asyncio
import hashlib
import os
import subprocess
import sys
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

ARCHIVE = Path("/tmp/x-dossier-fixture")
DB = Path("/tmp/x-dossier-auth.sqlite3")
BEFORE = Path("/tmp/x-dossier-before.sha256")
COUNTS = Path("/tmp/social-live-canary-counts.txt")
XROOT = Path("/run/potapoff-x-spool")
TGROOT = Path("/run/potapoff-tg-spool")
ACTIVE = "00000000-0000-4000-8000-000000000201"
EXPIRED = "00000000-0000-4000-8000-000000000202"
DISABLED = "00000000-0000-4000-8000-000000000203"


def digest() -> str:
    h = hashlib.sha256()
    for path in sorted(ARCHIVE.rglob("*")):
        if path.is_symlink():
            raise RuntimeError("Unexpected archive symlink")
        if path.is_file():
            h.update(path.relative_to(ARCHIVE).as_posix().encode())
            h.update(b"\0")
            h.update(path.read_bytes())
            h.update(b"\0")
    h.update(DB.read_bytes())
    return h.hexdigest()


def verify() -> None:
    assert digest() == BEFORE.read_text(encoding="ascii")
    print("PASS immutable X archive and authentication SQLite", flush=True)
    if COUNTS.exists():
        assert COUNTS.read_text() == "1,1"
        print("PASS exactly one signed X and one signed Telegram live request; zero provider calls", flush=True)


async def main() -> None:
    if ARCHIVE.exists() or DB.exists():
        raise RuntimeError("Fresh temporary fixture required")
    subprocess.run(
        [sys.executable, "/fixture/fixture_author_outcomes.py", str(ARCHIVE)], check=True
    )
    for path in ARCHIVE.rglob("*"):
        if path.is_symlink():
            raise RuntimeError("Unexpected fixture link")
        if path.is_file():
            path.chmod(0o444)
    for path in sorted(ARCHIVE.rglob("*"), reverse=True):
        if path.is_dir():
            path.chmod(0o555)
    ARCHIVE.chmod(0o555)

    os.environ["ENVIRONMENT"] = "test"
    os.environ["DATABASE_URL"] = "sqlite+aiosqlite://"
    os.environ["SECRET_KEY"] = os.environ.pop("X_DOSSIER_CANARY_KEY")
    os.environ["X_AUTHOR_OUTCOMES_READ_DIRECTORY"] = str(ARCHIVE)
    os.environ["TG_AUTOSTART"] = "false"
    os.environ["TG_PUBLIC_WEB_ENABLED"] = "false"
    os.environ["TG_DATASET_IMPORT_ENABLED"] = "false"
    os.environ["TG_DATASET_SYNC_ENABLED"] = "false"

    import uvicorn
    from app.services import telegram_spool_protocol as wire
    from app.services import x_public_bridge as xb

    for root in (XROOT, TGROOT):
        (root / "requests").mkdir()
        (root / "responses").mkdir()
    xkey, tgkey = "x" * 48, "t" * 48  # synthetic, offline only
    os.environ.update({
        "X_PUBLIC_BRIDGE_BEARER": xkey, "X_PUBLIC_BRIDGE_TRANSPORT": "spool",
        "X_PUBLIC_BRIDGE_SPOOL_DIR": str(XROOT),
        "TG_PUBLIC_BRIDGE_BEARER": tgkey, "TG_PUBLIC_BRIDGE_TRANSPORT": "spool",
        "TG_PUBLIC_BRIDGE_SPOOL_DIR": str(TGROOT),
    })
    target = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"
    calls = [0, 0]
    stop = threading.Event()

    class TgFixture:
        def get(self, mint):
            assert mint == target
            calls[1] += 1
            return 200, {
                "mint": mint, "status": "checked_configured_subset",
                "scope": "configured_public_broadcasts_only",
                "checked_at": "2026-12-30T00:00:00Z", "full_telegram_coverage": False,
                "verified_session": True, "from_cache": False, "sources": [{"channel": "@fixturepublic", "status": "checked_bounded", "checked": 1, "matching": 0, "source_channel_id": 9}], "rows": [],
                "global": {"status": "checked_bounded", "checked": 1,
                    "checked_at": "2026-12-30T00:00:00Z",
                    "quota": {"total_daily": 3, "remaining": 1, "query_is_free": True, "wait_till": None},
                    "rows": [{"platform": "telegram", "evidence_kind": "exact_public_text",
                        "source_url": "https://t.me/fixturepublic/12", "occurred_at": "2026-12-30T00:00:00Z",
                        "source_channel_id": 9, "public_broadcast_verified": True}]},
            }

    def loop():
        while not stop.is_set():
            for f in (XROOT / "requests").glob("*.json"):
                d = wire.verify(wire.read_file(f, wire.MAX_REQUEST), xkey)
                assert d["kind"] == xb.REQUEST and d["mint"] == target and "ticker" not in d
                calls[0] += 1
                payload = {"version": 1, "mint": target, "checkedAt": "2026-12-30T00:00:00Z",
                    "scope": "bounded_public_web_search", "complete": False, "archiveSaved": False,
                    "verifiedSession": True, "ticker": None, "tickerVerified": False, "fromCache": False,
                    "status": "evidence", "rows": [{"id": "123", "url": "https://x.com/fixture/status/123",
                        "handle": "fixture", "postedAt": "2026-12-30T00:00:00Z", "kind": "exact_mint",
                        "visibility": "public_guest_verified"}]}
                result = dict(d, kind=xb.RESULT, status=200, payload=payload)
                wire.atomic(wire.file_path(XROOT, "responses", d["id"]), wire.signed(result, xkey), wire.MAX_RESPONSE)
                wire.remove_exact(f)
            wire.host_once(str(TGROOT), tgkey, TgFixture(), lambda m: m == target)
            COUNTS.write_text(f"{calls[0]},{calls[1]}")
            stop.wait(.1)

    thread = threading.Thread(target=loop, daemon=True)
    thread.start()
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.core.config import Settings
    from app.db.base import Base
    from app.main import create_app
    from app.models.user import User

    engine = create_async_engine(f"sqlite+aiosqlite:///{DB}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        maker = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        async with maker() as db:
            db.add_all([
                User(id=ACTIVE, email="active-x@fixture.test", is_active=True,
                     auth_generation=1, subscription_expires_at=now + timedelta(days=1)),
                User(id=EXPIRED, email="expired-x@fixture.test", is_active=True,
                     auth_generation=1, subscription_expires_at=now - timedelta(days=1)),
                User(id=DISABLED, email="disabled-x@fixture.test", is_active=False,
                     auth_generation=1, subscription_expires_at=now + timedelta(days=1)),
            ])
            await db.commit()
    finally:
        await engine.dispose()
    BEFORE.write_text(digest(), encoding="ascii")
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
        stop.set()
        thread.join(timeout=3)
        await engine.dispose()
        verify()


if __name__ == "__main__":
    if sys.argv[1:] == ["--verify"]:
        verify()
    elif not sys.argv[1:]:
        asyncio.run(main())
    else:
        raise SystemExit("Unexpected arguments")
