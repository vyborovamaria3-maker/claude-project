from __future__ import annotations

import json
from functools import lru_cache
from typing import Any

from redis.asyncio import Redis

from app.core.config import Settings, get_settings


@lru_cache(maxsize=1)
def get_redis_client() -> Redis:
    settings: Settings = get_settings()
    return Redis.from_url(
        settings.redis_url,
        db=settings.redis_cache_db,
        decode_responses=True,
        socket_connect_timeout=settings.redis_socket_connect_timeout_seconds,
        socket_timeout=settings.redis_socket_timeout_seconds,
        health_check_interval=30,
        max_connections=settings.redis_cache_max_connections,
    )


async def cache_json(key: str, value: Any, ttl_seconds: int) -> None:
    if not isinstance(key, str) or not key.strip():
        raise ValueError("cache key must be a non-empty string")
    if not isinstance(ttl_seconds, int) or isinstance(ttl_seconds, bool) or ttl_seconds < 1:
        raise ValueError("cache TTL must be a positive integer")
    client = get_redis_client()
    await client.set(key, json.dumps(value, default=str), ex=ttl_seconds)


async def read_json_cache(key: str) -> Any | None:
    client = get_redis_client()
    raw = await client.get(key)
    if raw is None:
        return None
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        # Corrupt or legacy cache values are misses, not failed API requests.
        await client.delete(key)
        return None


async def delete_cache(key: str) -> None:
    client = get_redis_client()
    await client.delete(key)


async def close_redis_client() -> None:
    """Close the optional JSON-cache Redis pool without creating it at shutdown."""
    if get_redis_client.cache_info().currsize == 0:
        return
    client = get_redis_client()
    get_redis_client.cache_clear()
    await client.aclose()
