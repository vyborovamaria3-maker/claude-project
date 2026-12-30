from app.tasks.celery_app import celery_app
from app.tasks.etl import collect_tokens, refresh_links
from app.tasks.notifications import send_demo_notification
from app.tasks.periodic import execute


def test_only_verified_projection_and_transactional_wrapper_use_late_acknowledgement():
    assert refresh_links.acks_late is True
    assert refresh_links.reject_on_worker_lost is True
    assert refresh_links.max_retries == 3
    assert collect_tokens.acks_late is False
    assert send_demo_notification.acks_late is False
    assert celery_app.conf.task_reject_on_worker_lost is False
    assert execute.acks_late and execute.reject_on_worker_lost
    assert execute.ignore_result
    assert celery_app.conf.beat_scheduler == "app.tasks.periodic_scheduler:DatabaseScheduler"


def test_queue_and_messages_survive_broker_restart_without_early_prefetch():
    (queue,) = celery_app.conf.task_queues
    assert queue.name == queue.routing_key == "celery"
    assert queue.durable and queue.exchange.durable
    assert celery_app.conf.task_default_delivery_mode == 2
    assert celery_app.conf.worker_prefetch_multiplier == 1
    assert celery_app.conf.broker_connection_retry_on_startup is True
