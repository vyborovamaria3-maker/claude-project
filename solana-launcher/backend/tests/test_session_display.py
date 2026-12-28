"""Synthetic session display tests using genuine JWT/current-user auth."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import jwt
import pytest
from app.api.v1.users import router
from app.models.user import User
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest.mark.asyncio
async def test_session_display_is_authenticated_minimal_and_no_store():
    engine = create_async_engine("sqlite+aiosqlite://")
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(User.__table__.create)
        owner, disabled = str(uuid4()), str(uuid4())
        async with maker() as session:
            for i, uid in enumerate([owner, disabled]):
                session.add(User(
                    id=uid,
                    email="demo_fixture" if i == 0 else "disabled_fixture",
                    hashed_password="private-fixture-hash",
                    wallet_address=f"fixture_wallet_{i}",
                    is_active=i == 0,
                    subscription_expires_at=datetime.now(UTC) + timedelta(days=1),
                ))
            await session.commit()
        app = FastAPI()
        app.state.settings = SimpleNamespace(
            secret_key="fixture-test-key-" + "x" * 40, algorithm="HS256"
        )
        app.state.sessionmaker = maker
        app.include_router(router, prefix="/api/v1/users")

        def token(uid: str) -> str:
            return jwt.encode(
                {"sub": uid, "exp": datetime.now(UTC) + timedelta(minutes=1)},
                app.state.settings.secret_key,
                algorithm="HS256",
            )

        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="https://fixture.invalid"
        ) as client:
            path = "/api/v1/users/session-display"
            assert (await client.get(path)).status_code == 401
            response = await client.get(
                path, headers={"Cookie": "potapoff_access_token=" + token(owner)}
            )
            assert response.status_code == 200
            assert response.json() == {"display": "demo_fixture"}
            assert "no-store" in response.headers["cache-control"]
            assert "private-fixture-hash" not in response.text
            assert "fixture_wallet" not in response.text
            response = await client.get(
                path, headers={"Cookie": "potapoff_access_token=" + token(disabled)}
            )
            assert response.status_code == 401
    finally:
        await engine.dispose()
