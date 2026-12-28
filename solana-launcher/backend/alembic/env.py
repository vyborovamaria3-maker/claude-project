from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.core.config import get_settings
from app.db.base import Base
from app.models import analytics  # noqa: F401
from app.models import auth_log  # noqa: F401
from app.models import intelligence_memory  # noqa: F401
from app.models import social_intelligence  # noqa: F401
from app.models import subscription_order  # noqa: F401
from app.models import subscription_order_audit_event  # noqa: F401
from app.models import subscription_payment_evidence  # noqa: F401
from app.models import subscription_settings  # noqa: F401
from app.models import twitter_crawler_run  # noqa: F401
from app.models import twitter_crawler_settings  # noqa: F401
from app.models import twitter_discovery_admin  # noqa: F401
from app.models import twitter_discovery_scoring  # noqa: F401
from app.models import twitter_intelligence  # noqa: F401
from app.models import user  # noqa: F401
from app.models import web_subscription_order  # noqa: F401

config = context.config
settings = get_settings()
config.set_main_option("sqlalchemy.url", settings.database_url)

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def do_run_migrations(connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)

    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
