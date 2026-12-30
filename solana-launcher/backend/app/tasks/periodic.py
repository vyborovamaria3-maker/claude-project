"""Database-fenced periodic execution with atomic completion."""

import asyncio

from app.core.config import get_settings
from app.db.session import create_engine_and_sessionmaker
from app.services.cache import cache_scope
from app.services.periodic_work import execute as execute_work
from app.tasks.celery_app import celery_app


async def _execute(key: str, attempt: int | None = None) -> dict:
    engine, factory = create_engine_and_sessionmaker(get_settings())
    try:
        async with factory() as session:
            async with session.begin(), cache_scope():
                return await execute_work(session, key, attempt)
    finally:
        await engine.dispose()


@celery_app.task(
    name="app.tasks.periodic.execute",
    acks_late=True,
    reject_on_worker_lost=True,
    ignore_result=True,
)
def execute(key: str, attempt: int | None = None) -> dict:
    return asyncio.run(_execute(key, attempt))
