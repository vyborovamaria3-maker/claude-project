from unittest.mock import AsyncMock

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy.exc import OperationalError


async def test_health(client):
    response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"detail": "ok"}


async def test_ready(client):
    response = await client.get("/ready")
    assert response.status_code == 200
    assert response.json() == {"detail": "ready"}


@pytest.mark.parametrize("failure", ["redis", "database", "no_client", "timeout", "negative_ping"])
async def test_readiness_fails_without_disclosing_connection_details(client, test_app, failure):
    test_app.state.settings.environment = "production"
    redis = AsyncMock()
    redis.ping.return_value = True
    test_app.state.redis = redis
    if failure == "redis":
        redis.ping.side_effect = RedisConnectionError("fixture-sensitive-url")
    elif failure == "no_client":
        test_app.state.redis = None
    elif failure == "negative_ping":
        redis.ping.return_value = False
    elif failure == "timeout":
        redis.ping.side_effect = TimeoutError("fixture-sensitive-url")
    else:

        def unavailable():
            raise OperationalError("fixture-sensitive-url", {}, Exception("fixture-sensitive-url"))

        test_app.state.sessionmaker = unavailable
    response = await client.get("/ready")
    assert response.status_code == 503
    assert response.json() == {"detail": "not ready"}
    assert (await client.get("/health")).status_code == 200


async def test_production_readiness_probes_both_dependencies(client, test_app):
    test_app.state.settings.environment = "prod"
    test_app.state.redis = AsyncMock()
    test_app.state.redis.ping.return_value = True
    assert (await client.get("/ready")).status_code == 200
    test_app.state.redis.ping.assert_awaited_once()
