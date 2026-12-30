"""A database-fenced Beat publisher with durable dispatch reconciliation."""

import asyncio
import logging

from celery.beat import Scheduler

from app.core.config import get_settings
from app.db.session import create_engine_and_sessionmaker
from app.services.periodic_work import TASK, reconcile

logger = logging.getLogger(__name__)


class DatabaseScheduler(Scheduler):
    def _publish(self, key: str, attempt: int) -> None:
        options = {
            **self.app.conf.broker_transport_options,
            "read_timeout": 5,
            "write_timeout": 5,
        }
        with self.app.connection_for_write(transport_options=options) as connection:
            connection.ensure_connection(max_retries=0)
            result = self.app.send_task(
                TASK,
                args=[key],
                kwargs={"attempt": attempt},
                task_id=key,
                delivery_mode=2,
                retry=False,
                ignore_result=True,
                connection=connection,
            )
            result.backend = None

    def setup_schedule(self):
        # All configured entries go through the database outbox, including
        # after process/container restarts. No local schedule file is used.
        pass

    async def _tick(self) -> dict[str, int]:
        engine, factory = create_engine_and_sessionmaker(get_settings())
        try:

            async def publish(key: str, attempt: int) -> None:
                # Keep bounded transport I/O off the database event loop.
                # A confirmed message may be repeated after a DB commit failure.
                # Completion deduplication belongs to PostgreSQL, never Redis.
                await asyncio.to_thread(self._publish, key, attempt)

            return await reconcile(
                factory,
                self.app.conf.beat_schedule,
                publish,
                resend_seconds=float(self.app.conf.get("periodic_redelivery_seconds", 120)),
            )
        finally:
            await engine.dispose()

    def tick(self, **kwargs):
        try:
            result = asyncio.run(self._tick())
            if result["published"] or result["blocked"]:
                logger.info("Periodic dispatch summary %s", result)
        except Exception as error:
            # Broker/database exception strings may include credentials.
            cause = error.__cause__ or error
            logger.error(
                "Periodic scheduling failed (%s, cause=%s, errno=%s)",
                type(error).__name__,
                type(cause).__name__,
                cause.errno if isinstance(cause, OSError) else None,
            )
        return 5.0
