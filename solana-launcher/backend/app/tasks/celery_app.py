import os

from celery import Celery
from kombu import Exchange, Queue

from app.core.config import get_settings

settings = get_settings()


def _schedule_seconds(name: str, default: float, *, minimum: float, maximum: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
    except ValueError:
        value = default
    return max(minimum, min(maximum, value))


kol_trade_sync_interval = _schedule_seconds(
    "KOL_TRADE_SYNC_INTERVAL_SECONDS",
    1200.0,
    minimum=300.0,
    maximum=86400.0,
)

celery_app = Celery(
    "potapoff",
    broker=settings.celery_broker_url,
    backend=settings.celery_result_backend,
    include=[
        "app.tasks.notifications",
        "app.tasks.etl",
        "app.tasks.intelligence",
        "app.tasks.kols",
        "app.tasks.periodic",
    ],
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    task_default_queue="celery",
    task_default_exchange="celery",
    task_default_routing_key="celery",
    task_queues=(
        Queue("celery", Exchange("celery", durable=True), routing_key="celery", durable=True),
    ),
    task_default_delivery_mode=2,
    # Keep early acknowledgement for tasks without proven replay semantics.
    task_acks_late=False,
    task_reject_on_worker_lost=False,
    worker_prefetch_multiplier=1,
    broker_connection_retry_on_startup=True,
    broker_connection_timeout=3,
    broker_transport_options={"confirm_publish": True},
    beat_scheduler="app.tasks.periodic_scheduler:DatabaseScheduler",
    task_publish_retry=True,
    task_publish_retry_policy={
        "max_retries": 3,
        "interval_start": 0.2,
        "interval_step": 0.5,
        "interval_max": 2.0,
    },
    result_expires=86400,
    beat_schedule={
        "collect-pumpfun-tokens-every-5-minutes": {
            "task": "app.tasks.etl.collect_tokens",
            "schedule": 300.0,
        },
        "refresh-token-metrics-hourly": {
            "task": "app.tasks.etl.refresh_metrics",
            "schedule": 3600.0,
        },
        "refresh-insider-links-daily": {
            "task": "app.tasks.etl.refresh_links",
            "schedule": 86400.0,
        },
        "bootstrap-collector-jobs": {
            "task": "app.tasks.etl.bootstrap_jobs",
            "schedule": 900.0,
        },
        "evaluate-intelligence-outcomes-every-15-minutes": {
            "task": "app.tasks.intelligence.evaluate_matured_outcomes",
            "schedule": 900.0,
        },
        "sync-kol-trade-events": {
            "task": "app.tasks.kols.sync_trade_events",
            "schedule": kol_trade_sync_interval,
        },
        "refresh-kol-wallet-metrics-every-5-minutes": {
            "task": "app.tasks.kols.refresh_metrics",
            "schedule": 300.0,
        },
    },
)
