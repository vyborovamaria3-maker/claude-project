"""Check database-backed periodic publisher freshness and blocked work."""

import asyncio

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.session import create_engine_and_sessionmaker
from app.models.periodic_run import PeriodicHeartbeat, PeriodicRun


async def check(session: AsyncSession) -> bool:
    heartbeat = await session.get(PeriodicHeartbeat, 1)
    now = await session.scalar(select(func.now()))
    blocked = await session.scalar(
        select(func.count()).select_from(PeriodicRun).where(PeriodicRun.status == "blocked")
    )
    oldest = await session.scalar(
        select(func.min(PeriodicRun.created_at)).where(PeriodicRun.status == "pending")
    )
    return bool(
        heartbeat
        and now
        and 0 <= (now - heartbeat.tick_at).total_seconds() <= 60
        and not blocked
        and (oldest is None or (now - oldest).total_seconds() <= 3600)
    )


async def healthy() -> bool:
    engine, factory = create_engine_and_sessionmaker(get_settings())
    try:
        async with factory() as session:
            return await check(session)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    try:
        result = asyncio.run(healthy())
    except Exception:
        result = False
    print("Periodic publisher healthy" if result else "Periodic publisher unavailable or blocked")
    raise SystemExit(0 if result else 1)
