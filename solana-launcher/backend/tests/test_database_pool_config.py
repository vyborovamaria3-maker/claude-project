import pytest
from app.core.config import Settings
from app.db.session import create_engine_and_sessionmaker
from pydantic import ValidationError


SECRET = "a9f4c2e8d7b1f6a3c9e5d2b8f7a4c1e9d6b3f8a2c5e7d4b9a1f3c6e8d2b7a5c9"


def settings(**overrides):
    values = {"secret_key": SECRET, "environment": "development"}
    values.update(overrides)
    return Settings(**values)


def test_postgres_engine_uses_bounded_pool_options():
    config = settings(
        database_url="postgresql+asyncpg://user:pass@localhost:5432/potapoff",
        database_pool_size=7,
        database_max_overflow=3,
        database_pool_timeout_seconds=12,
        database_pool_recycle_seconds=900,
    )
    engine, _ = create_engine_and_sessionmaker(config)
    try:
        assert engine.pool.size() == 7
        assert engine.pool._max_overflow == 3
        assert engine.pool._timeout == 12
        assert engine.pool._recycle == 900
        assert engine.pool._pool.use_lifo is True
    finally:
        # Engine has not opened a network connection in this unit test.
        import asyncio
        asyncio.run(engine.dispose())


def test_sqlite_engine_uses_compatible_pool_without_postgres_options():
    config = settings(database_url="sqlite+aiosqlite:///:memory:")
    engine, _ = create_engine_and_sessionmaker(config)
    try:
        assert engine.dialect.name == "sqlite"
    finally:
        import asyncio
        asyncio.run(engine.dispose())


@pytest.mark.parametrize(
    "name,value",
    [
        ("database_pool_size", 0),
        ("database_pool_size", 51),
        ("database_max_overflow", -1),
        ("database_pool_timeout_seconds", 0),
        ("database_pool_recycle_seconds", 59),
        ("redis_cache_max_connections", 0),
    ],
)
def test_pool_settings_reject_out_of_range_values(name, value):
    with pytest.raises(ValidationError):
        settings(**{name: value})
