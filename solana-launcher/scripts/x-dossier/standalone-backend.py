"""Offline installed-image X dossier + #402 generation canary, synthetic data only."""
from __future__ import annotations

import asyncio
import hashlib
import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

ARCHIVE = Path("/tmp/x-dossier-fixture")
DB = Path("/tmp/x-dossier-auth.sqlite3")
BEFORE = Path("/tmp/x-dossier-before.sha256")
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
        await engine.dispose()
        verify()


if __name__ == "__main__":
    if sys.argv[1:] == ["--verify"]:
        verify()
    elif not sys.argv[1:]:
        asyncio.run(main())
    else:
        raise SystemExit("Unexpected arguments")
