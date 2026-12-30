"""PostgreSQL outbox for the seven database-writing periodic operations.

External operations are read-only fetches and replaceable cache writes. No
notification, payment, invitation or arbitrary task can enter this allowlist.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime, timedelta
from math import isfinite
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.periodic_run import PeriodicHeartbeat, PeriodicRun
from app.services.etl import (
    get_or_create_jobs,
    sync_metrics_for_active_tokens,
    sync_pumpfun_tokens,
    sync_wallet_links_and_top_wallets,
)
from app.services.intelligence_outcomes import evaluate_matured_outcomes
from app.services.kol_metrics import refresh_kol_metrics
from app.services.kol_trade_ingestion import sync_kol_trade_events

OPERATIONS = (
    "app.tasks.etl.collect_tokens",
    "app.tasks.etl.refresh_metrics",
    "app.tasks.etl.refresh_links",
    "app.tasks.etl.bootstrap_jobs",
    "app.tasks.intelligence.evaluate_matured_outcomes",
    "app.tasks.kols.sync_trade_events",
    "app.tasks.kols.refresh_metrics",
)
MAX_DISPATCHES = 10
TASK = "app.tasks.periodic.execute"


def run_key(task: str, scheduled_for: datetime) -> str:
    if task not in OPERATIONS:
        raise ValueError("Operation is outside the periodic allowlist")
    # SQLite fixture datetimes lose their timezone; persisted times are UTC.
    if scheduled_for.tzinfo is None:
        scheduled_for = scheduled_for.replace(tzinfo=UTC)
    return f"periodic-v1:{task}:{int(scheduled_for.timestamp())}"


def schedules(entries: Mapping[str, Any]) -> dict[str, int]:
    result = {}
    for entry in entries.values():
        task = entry["task"]
        interval = float(entry["schedule"])
        if task not in OPERATIONS or task in result:
            raise ValueError("Periodic schedule must contain unique allowlisted operations")
        if not isfinite(interval) or interval < 1 or not interval.is_integer():
            raise ValueError("Periodic schedule requires whole-second positive intervals")
        if entry.get("args") or entry.get("kwargs") or entry.get("options"):
            raise ValueError("Periodic operations do not accept arguments or publish overrides")
        result[task] = int(interval)
    return result


async def lock_operation(session: AsyncSession, task: str) -> None:
    if task not in OPERATIONS:
        raise ValueError("Operation is outside the periodic allowlist")
    if session.get_bind().dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(21805, :operation)"),
            {"operation": OPERATIONS.index(task) + 1},
        )


async def invoke(session: AsyncSession, task: str) -> dict:
    if task == OPERATIONS[0]:
        return {"tokens": await sync_pumpfun_tokens(session)}
    if task == OPERATIONS[1]:
        return {"metrics": await sync_metrics_for_active_tokens(session)}
    if task == OPERATIONS[2]:
        return {"links": await sync_wallet_links_and_top_wallets(session)}
    if task == OPERATIONS[3]:
        await get_or_create_jobs(session, commit=False)
        return {"bootstrapped": 1}
    if task == OPERATIONS[4]:
        return await evaluate_matured_outcomes(session, commit=False)
    if task == OPERATIONS[5]:
        return await sync_kol_trade_events(session)
    if task == OPERATIONS[6]:
        return await refresh_kol_metrics(session)
    raise ValueError("Operation is outside the periodic allowlist")


async def execute(session: AsyncSession, key: str, attempt: int | None = None) -> dict:
    # Read identity, then acquire locks in one order across direct and periodic
    # workers. Refresh the row after waiting, including cached ORM instances.
    task = await session.scalar(select(PeriodicRun.task_name).where(PeriodicRun.key == key))
    if task is None:
        raise LookupError("Periodic work has no authoritative record")
    await lock_operation(session, task)
    row = await session.scalar(
        select(PeriodicRun)
        .where(PeriodicRun.key == key)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None or run_key(task, row.scheduled_for) != key:
        raise ValueError("Periodic work identity mismatch")
    scheduled = row.scheduled_for
    if scheduled.tzinfo is None:
        scheduled = scheduled.replace(tzinfo=UTC)
    now = await session.scalar(select(func.now()))
    if not isinstance(now, datetime):
        raise RuntimeError("Database time is unavailable")
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    if scheduled > now:
        raise ValueError("Periodic work is not due")
    if row.status != "pending":
        return {"state": row.status, "deduplicated": True, "result": row.result}
    # Delivery itself proves this generation reached the broker, even when
    # the publisher lost the confirmation or its transaction rolled back.
    # Older and duplicate deliveries never advance the counter twice.
    if attempt is not None:
        if type(attempt) is not int or not 1 <= attempt <= min(MAX_DISPATCHES, row.dispatches + 1):
            raise ValueError("Invalid periodic dispatch generation")
        if attempt > row.dispatches:
            row.dispatches = attempt
            row.last_dispatched_at = now
    result = await invoke(session, task)
    row.result = result
    row.status = "done"
    row.completed_at = datetime.now(UTC)
    await session.flush()
    # The caller commits both effects and completion together.
    return {"state": "done", "deduplicated": False, "result": result}


async def reconcile(
    factory: async_sessionmaker[AsyncSession],
    entries: Mapping[str, Any],
    publish: Callable[[str, int], Awaitable[None]],
    *,
    resend_seconds: float = 120,
) -> dict[str, int]:
    intervals = schedules(entries)
    if not isfinite(resend_seconds) or resend_seconds < 1:
        raise ValueError("Redelivery interval must be at least one second")
    async with factory() as leader:
        if leader.get_bind().dialect.name != "postgresql":
            raise RuntimeError("The periodic scheduler requires PostgreSQL fencing")
        if not await leader.scalar(text("SELECT pg_try_advisory_xact_lock(21804, 3)")):
            return {"leader": 0, "created": 0, "published": 0, "blocked": 0}
        now = await leader.scalar(text("SELECT clock_timestamp()"))
        assert isinstance(now, datetime)
        created = published = blocked = 0
        # Commit intent before publishing. Retain at most one unfinished run per
        # operation and coalesce downtime into the latest UTC interval.
        async with factory() as session:
            for task, interval in intervals.items():
                unfinished = await session.scalar(
                    select(PeriodicRun.key)
                    .where(PeriodicRun.task_name == task, PeriodicRun.status != "done")
                    .limit(1)
                )
                if unfinished:
                    continue
                slot = datetime.fromtimestamp(int(now.timestamp()) // interval * interval, UTC)
                key = run_key(task, slot)
                if await session.get(PeriodicRun, key) is None:
                    session.add(PeriodicRun(key=key, task_name=task, scheduled_for=slot))
                    created += 1
            await session.commit()
        due = (
            PeriodicRun.status == "pending",
            PeriodicRun.scheduled_for <= now,
            PeriodicRun.task_name.in_(intervals),
            PeriodicRun.last_dispatched_at.is_(None)
            | (PeriodicRun.last_dispatched_at <= now - timedelta(seconds=resend_seconds)),
        )
        keys = (
            await leader.scalars(
                select(PeriodicRun.key)
                .where(*due)
                .order_by(PeriodicRun.scheduled_for, PeriodicRun.key)
                .limit(25)
            )
        ).all()
        # A later broker failure must not roll back an earlier confirmation.
        # Recheck eligibility under the row lock after each network round trip.
        for key in keys:
            async with factory.begin() as session:
                row = await session.scalar(
                    select(PeriodicRun)
                    .where(PeriodicRun.key == key, *due)
                    .with_for_update(skip_locked=True)
                )
                if row is None:
                    continue
                if row.dispatches >= MAX_DISPATCHES:
                    row.status = "blocked"
                    blocked += 1
                    continue
                await publish(row.key, row.dispatches + 1)
                row.dispatches += 1
                row.last_dispatched_at = now
                published += 1
        async with factory.begin() as session:
            heartbeat = await session.get(PeriodicHeartbeat, 1)
            if heartbeat is None:
                session.add(PeriodicHeartbeat(id=1, tick_at=now))
            else:
                heartbeat.tick_at = now
        return {"leader": 1, "created": created, "published": published, "blocked": blocked}
