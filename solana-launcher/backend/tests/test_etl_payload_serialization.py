import json
from datetime import UTC, datetime

import pytest
from app.models.analytics import Token
from app.services import etl
from sqlalchemy import select


@pytest.mark.asyncio
async def test_slotted_token_payload_survives_cold_and_warm_json_cache(test_app, monkeypatch):
    cache = {}

    async def read(key):
        return cache.get(key)

    async def write(key, value, ttl_seconds):
        cache[key] = json.loads(json.dumps(value, default=str))

    async def fetch(*args, **kwargs):
        return [{"mint": "cache-token", "createdAt": "2026-12-01T00:00:00+00:00"}]

    monkeypatch.setattr(etl, "read_json_cache", read)
    monkeypatch.setattr(etl, "cache_json", write)
    monkeypatch.setattr(etl, "_request_json", fetch)
    async with test_app.state.sessionmaker() as session:
        assert await etl.sync_pumpfun_tokens(session) == 1
        await session.commit()
        assert await etl.sync_pumpfun_tokens(session) == 1
        await session.commit()
        token = (await session.scalars(select(Token))).one()
        assert token.creation_date.replace(tzinfo=UTC) == datetime(2026, 12, 1, tzinfo=UTC)
