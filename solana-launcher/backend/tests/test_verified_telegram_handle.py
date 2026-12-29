import hashlib
import hmac
import json
from datetime import UTC, datetime
from urllib.parse import urlencode

import pytest
from app.core.security import create_access_token
from app.models.auth_log import AuthLog
from app.models.user import User
from app.services.auth import build_telegram_secret
from sqlalchemy import select

# Offline fixture only; no provider calls.
BOT_TOKEN = "123456:synthetic-test-proof"


def signed_init_data(user):
    fields = {
        "auth_date": str(int(datetime.now(UTC).timestamp())),
        "user": json.dumps(user, separators=(",", ":")),
    }
    check = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    fields["hash"] = hmac.new(
        build_telegram_secret(BOT_TOKEN), check.encode(), hashlib.sha256
    ).hexdigest()
    return urlencode(fields)


@pytest.mark.asyncio
async def test_verified_login_audit_exact_handle_change_and_absence(client, test_app, monkeypatch):
    cfg = test_app.state.settings
    monkeypatch.setattr(cfg, "telegram_bot_token", BOT_TOKEN)
    tid = 900001234
    identity = {"id": tid, "first_name": "Fixture", "username": "ProofFirst"}
    # A signed payload supplies exactly the public field, not the login alias.
    first = await client.post("/api/v1/auth/telegram/verify", json={
        "init_data": signed_init_data(identity),
    })
    assert first.status_code == 200, first.text

    async def current():
        async with test_app.state.sessionmaker() as session:
            user = await session.scalar(select(User).where(User.telegram_id == str(tid)))
            assert user is not None
            logs = (await session.scalars(
                select(AuthLog).where(
                    AuthLog.user_id == user.id, AuthLog.provider == "telegram",
                    AuthLog.event_type == "telegram_login", AuthLog.success.is_(True),
                ).order_by(AuthLog.created_at, AuthLog.id)
            )).all()
            return user.id, user.telegram_username, [row.meta for row in logs]

    uid, saved, logs = await current()
    assert saved == "ProofFirst"
    assert logs == [{
        "action": "login", "telegram_identity_source": "signed_init_data",
        "telegram_username": "ProofFirst",
    }]

    # Tampering with the signed payload cannot create a verified handle.
    spoof = (signed_init_data(identity)).replace("ProofFirst", "Injected")
    refused = await client.post("/api/v1/auth/telegram/verify", json={"init_data": spoof})
    assert refused.status_code == 401
    assert (await current())[2] == logs
    changed = {**identity, "username": "SecondHandle"}
    result = await client.post("/api/v1/auth/telegram/verify", json={
        "init_data": signed_init_data(changed),
    })
    assert result.status_code == 200, result.text
    same_uid, saved, logs = await current()
    assert same_uid == uid and saved == "SecondHandle"
    assert logs[-1]["telegram_username"] == "SecondHandle"
    assert logs[-1]["telegram_identity_source"] == "signed_init_data"

    # No username in a genuine signed login clears the stored field and proof.
    missing = await client.post("/api/v1/auth/telegram/verify", json={
        "init_data": signed_init_data({"id": tid, "first_name": "Fixture"}),
    })
    assert missing.status_code == 200, missing.text
    same_uid, saved, logs = await current()
    assert same_uid == uid and saved is None
    assert logs[-1] == {
        "action": "login", "telegram_identity_source": "signed_init_data",
        "telegram_username": None,
    }


@pytest.mark.asyncio
async def test_verified_link_records_exact_public_handle(client, test_app, monkeypatch):
    cfg = test_app.state.settings
    monkeypatch.setattr(cfg, "telegram_bot_token", BOT_TOKEN)
    async with test_app.state.sessionmaker() as session:
        user = User(email="link-fixture@example.com")
        session.add(user)
        await session.commit()
        uid = user.id
    token = create_access_token(subject=uid, settings=cfg)
    result = await client.post("/api/v1/auth/link", headers={
        "Authorization": "Bearer " + token,
    }, json={"init_data": signed_init_data({"id": 900001235, "username": "LinkedProof"})})
    assert result.status_code == 200, result.text
    async with test_app.state.sessionmaker() as session:
        user = await session.get(User, uid)
        assert user is not None
        assert user.telegram_id == "900001235" and user.telegram_username == "LinkedProof"
        log = await session.scalar(select(AuthLog).where(
            AuthLog.user_id == uid, AuthLog.event_type == "link_telegram",
            AuthLog.provider == "telegram", AuthLog.success.is_(True),
        ))
        assert log is not None and log.telegram_id == "900001235"
        assert log.meta == {
            "linked_to": "user", "telegram_identity_source": "signed_init_data",
            "telegram_username": "LinkedProof",
        }
