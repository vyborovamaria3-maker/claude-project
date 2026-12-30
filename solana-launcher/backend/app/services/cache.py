from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from contextvars import ContextVar
from typing import Any

from redis.asyncio import Redis

from app.core.config import Settings, get_settings

_active_client: ContextVar[Redis | None] = ContextVar("etl_redis", default=None)


def get_redis_client() -> Redis:
    settings: Settings = get_settings()
    return Redis.from_url(
        settings.redis_url,
        db=settings.redis_cache_db,
        decode_responses=True,
    )


@asynccontextmanager
async def cache_scope() -> AsyncIterator[Redis]:
    """Share a pool during one operation and close it before asyncio.run exits."""
    active = _active_client.get()
    if active is not None:
        yield active
        return
    async with get_redis_client() as client:
        token = _active_client.set(client)
        try:
            yield client
        finally:
            _active_client.reset(token)


async def cache_json(key: str, value: Any, ttl_seconds: int) -> None:
    async with cache_scope() as client:
        await client.set(key, json.dumps(value, default=str), ex=ttl_seconds)


async def read_json_cache(key: str) -> Any | None:
    async with cache_scope() as client:
        raw = await client.get(key)
    if raw is None:
        return None
    return json.loads(raw)


async def delete_cache(key: str) -> None:
    async with cache_scope() as client:
        await client.delete(key)
