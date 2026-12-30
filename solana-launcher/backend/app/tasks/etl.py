from __future__ import annotations

import asyncio

from sqlalchemy.exc import DBAPIError, OperationalError

from app.core.config import get_settings
from app.db.session import create_engine_and_sessionmaker
from app.services.cache import cache_scope
from app.services.etl import (
    get_or_create_jobs,
    run_full_collection,
    sync_metrics_for_active_tokens,
    sync_pumpfun_tokens,
    sync_wallet_links_and_top_wallets,
)
from app.services.periodic_work import lock_operation
from app.tasks.celery_app import celery_app


async def _run_with_session(coro, operation: str | None = None):
    settings = get_settings()
    engine, sessionmaker = create_engine_and_sessionmaker(settings)
    async with sessionmaker() as session:
        try:
            if operation:
                await lock_operation(session, operation)
            async with cache_scope():
                result = await coro(session)
            await session.commit()
            return result
        except Exception:
            await session.rollback()
            raise
        finally:
            await engine.dispose()


@celery_app.task(name="app.tasks.etl.collect_tokens")
def collect_tokens() -> dict[str, int]:
    return asyncio.run(_run_with_session(sync_pumpfun_tokens, "app.tasks.etl.collect_tokens"))


@celery_app.task(name="app.tasks.etl.refresh_metrics")
def refresh_metrics() -> dict[str, int]:
    return asyncio.run(
        _run_with_session(sync_metrics_for_active_tokens, "app.tasks.etl.refresh_metrics")
    )


@celery_app.task(
    name="app.tasks.etl.refresh_links",
    bind=True,
    acks_late=True,
    reject_on_worker_lost=True,
    autoretry_for=(OperationalError, OSError),
    retry_backoff=2,
    retry_backoff_max=30,
    retry_jitter=True,
    max_retries=3,
)
def refresh_links(self) -> int:
    try:
        return asyncio.run(
            _run_with_session(sync_wallet_links_and_top_wallets, "app.tasks.etl.refresh_links")
        )
    except DBAPIError as error:
        if error.connection_invalidated:
            raise self.retry(exc=error, countdown=2) from error
        raise


@celery_app.task(name="app.tasks.etl.bootstrap_jobs")
def bootstrap_jobs() -> None:
    asyncio.run(_run_with_session(get_or_create_jobs, "app.tasks.etl.bootstrap_jobs"))


@celery_app.task(name="app.tasks.etl.run_full_collection")
def run_collection() -> dict[str, int]:
    return asyncio.run(_run_with_session(lambda session: run_full_collection(session)))
