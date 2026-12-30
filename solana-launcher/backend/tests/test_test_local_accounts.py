"""Actual FastAPI/SQLAlchemy integration fixtures for local TEST-only accounts."""

import hashlib
import importlib.util
import pathlib
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from app.core.security import create_access_token, get_password_hash
from app.models.auth_log import AuthLog
from app.models.test_local_accounts import TestCredentialSync as Ledger
from app.models.test_local_accounts import TestDeletedIdentity as Tombstone
from app.models.user import User
from sqlalchemy import select

SYNC_KEY = "test-sync-" + "s" * 40
ADMIN_KEY = "test-delete-admin-" + "a" * 40
ISSUER_KEY = "test-delete-issuer-" + "i" * 40
AUDIT_KEY = "test-delete-audit-" + "u" * 40
ACCESS_KEY = "test-access-" + "x" * 40
SYNC = "/api/v1/users/internal/telegram-test/credential-sync"
DELETE = "/api/v1/users/internal/telegram-test/hard-delete"


async def enable(test_app, monkeypatch):
    cfg = test_app.state.settings
    monkeypatch.setattr(cfg, "debug", False)
    monkeypatch.setattr(cfg, "frontend_url", "https://localhost:28443")
    monkeypatch.setattr(cfg, "test_local_control_scope", "local-telegram-test")
    monkeypatch.setattr(cfg, "test_credential_sync_key", SYNC_KEY)
    monkeypatch.setattr(cfg, "test_account_delete_admin_key", ADMIN_KEY)
    monkeypatch.setattr(cfg, "test_account_delete_issuer_key", ISSUER_KEY)
    monkeypatch.setattr(cfg, "test_account_delete_audit_key", AUDIT_KEY)
    monkeypatch.setattr(cfg, "user_access_admin_key", ACCESS_KEY)
    path = pathlib.Path(__file__).parents[1] / "alembic/versions/0039_test_local_accounts.py"
    spec = importlib.util.spec_from_file_location("test_local_gate_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    async with test_app.state.engine.begin() as conn:
        await conn.exec_driver_sql(migration.SQLITE_INSERT)
        await conn.exec_driver_sql(migration.SQLITE_UPDATE)
        await conn.exec_driver_sql(migration.SQLITE_ORDER_INSERT)
        await conn.exec_driver_sql(migration.SQLITE_ORDER_UPDATE)
    return cfg


def signup(*, uid=None, tg="123456789", login="fixture1", password="P" * 32):
    return {
        "request_id": str(uuid4()),
        "user_id": uid or str(uuid4()),
        "telegram_id": tg,
        "login": login,
        "expires_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "password_hash": get_password_hash(password),
        "demo_grant_id": hashlib.sha256(uuid4().bytes).hexdigest(),
        "proof_timestamp": int(time.time()),
    }


def sh():
    return {"X-Test-Credential-Sync-Key": SYNC_KEY}


def ah():
    return {"X-Test-Account-Delete-Admin-Key": ADMIN_KEY}


def ih():
    return {"X-Test-Account-Delete-Issuer-Key": ISSUER_KEY}


def identity(body, oid, gen=1):
    return {
        "operation_id": oid,
        "user_id": body["user_id"],
        "telegram_id": body["telegram_id"],
        "revoked_generation": gen,
    }


async def disable(client, uid):
    return await client.put(
        f"/api/v1/users/admin/{uid}/access",
        headers={"X-User-Access-Admin-Key": ACCESS_KEY},
        json={
            "active": False,
            "expected_active": True,
            "expected_generation": 0,
            "operator": "fixture",
        },
    )


@pytest.mark.asyncio
async def test_sync_default_off_scope_keys_password_and_idempotency(client, test_app, monkeypatch):
    body = signup()
    assert (await client.post(SYNC, json=body)).status_code == 503
    cfg = await enable(test_app, monkeypatch)
    assert (await client.post(SYNC, json=body)).status_code == 403
    assert (await client.post(SYNC, json=body, headers=ih())).status_code == 403
    monkeypatch.setattr(cfg, "frontend_url", "https://public.example:443")
    assert (await client.post(SYNC, json=body, headers=sh())).status_code == 503
    monkeypatch.setattr(cfg, "frontend_url", "https://localhost:28443")
    assert (
        await client.post(
            SYNC, json={**body, "proof_timestamp": int(time.time()) - 121}, headers=sh()
        )
    ).status_code == 403
    first = await client.post(SYNC, json=body, headers=sh())
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "committed"
    assert first.json()["user_id"] == body["user_id"] and "password_hash" not in first.json()
    again = await client.post(SYNC, json=body, headers=sh())
    assert again.status_code == 200 and again.json()["status"] == "already_committed"
    assert (
        await client.post(SYNC, json={**body, "request_id": str(uuid4())}, headers=sh())
    ).status_code == 409
    assert (
        await client.post(SYNC, json=signup(tg="123456790", login="FIXTURE1"), headers=sh())
    ).status_code == 409
    assert (
        await client.post(SYNC, json=signup(tg=body["telegram_id"], login="fixture2"), headers=sh())
    ).status_code == 409
    async with test_app.state.sessionmaker() as s:
        user = await s.get(User, body["user_id"])
        assert user.email == body["login"] and user.telegram_id is None and not user.is_superuser
        assert user.auth_generation == 0 and user.hashed_password == body["password_hash"]
        ledger = await s.get(Ledger, body["request_id"])
        assert ledger.user_id == body["user_id"] and ledger.demo_grant_id == body["demo_grant_id"]
    # Actual password login uses TEST login, not an EmailStr or inferred Telegram link.
    login = await client.post(
        "/api/v1/auth/login-password", json={"login": body["login"], "password": "P" * 32}
    )
    assert login.status_code == 200, login.text
    assert (await disable(client, body["user_id"])).status_code == 200
    assert (await client.post(SYNC, json=body, headers=sh())).status_code == 409
    status = {k: body[k] for k in ("request_id", "user_id", "telegram_id")}
    assert (await client.post(SYNC + "/status", json=status, headers=sh())).status_code == 409


@pytest.mark.asyncio
async def test_delete_requires_disabled_synced_account_and_both_receipts(
    client, test_app, monkeypatch
):
    cfg = await enable(test_app, monkeypatch)
    body = signup()
    first = await client.post(SYNC, json=body, headers=sh())
    assert first.status_code == 200, first.text
    uid = body["user_id"]
    oid = str(uuid4())
    grant = {
        "operation_id": oid,
        "telegram_id": body["telegram_id"],
        "login": body["login"],
        "expires_at": body["expires_at"],
        "demo_grant_id": body["demo_grant_id"],
        "revoked_generation": 1,
        "operator": "fixture-admin",
    }
    url = f"/api/v1/users/admin/{uid}/test-hard-delete"
    assert (await client.post(url, json=grant, headers=ah())).status_code == 409
    old_token = create_access_token(subject=uid, settings=cfg)
    assert (await disable(client, uid)).status_code == 200
    assert (await client.post(url, json=grant, headers=ih())).status_code == 403
    approved = await client.post(url, json=grant, headers=ah())
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "authorized"
    # DB-level pending guard forbids restoration or fresh same-TG creation.
    restored = await client.put(
        f"/api/v1/users/admin/{uid}/access",
        headers={"X-User-Access-Admin-Key": ACCESS_KEY},
        json={
            "active": True,
            "expected_active": False,
            "expected_generation": 1,
            "operator": "fixture",
        },
    )
    assert restored.status_code != 200
    new = signup(tg=body["telegram_id"], login="freshdemo", password="Q" * 32)
    assert (await client.post(SYNC, json=new, headers=sh())).status_code == 409
    ident = identity(body, oid)
    assert (
        await client.post(
            DELETE + "/finalize",
            json={**ident, "test_deleted_receipt_id": str(uuid4())},
            headers=ih(),
        )
    ).status_code == 409
    prepare = str(uuid4())
    committed = await client.post(
        DELETE + "/commit", json={**ident, "prepare_receipt_id": prepare}, headers=ih()
    )
    assert committed.status_code == 200, committed.text
    assert committed.json()["status"] == "core_deleted"
    assert (
        await client.get("/api/v1/users/me", headers={"Authorization": "Bearer " + old_token})
    ).status_code == 401
    assert (await client.post(SYNC, json=new, headers=sh())).status_code == 409
    assert (
        await client.post(
            DELETE + "/commit", json={**ident, "prepare_receipt_id": str(uuid4())}, headers=ih()
        )
    ).status_code == 409
    repeated = await client.post(
        DELETE + "/commit", json={**ident, "prepare_receipt_id": prepare}, headers=ih()
    )
    assert repeated.status_code == 200 and repeated.json()["status"] == "core_deleted"
    finished = await client.post(
        DELETE + "/finalize", json={**ident, "test_deleted_receipt_id": str(uuid4())}, headers=ih()
    )
    assert finished.status_code == 200, finished.text
    assert finished.json()["status"] == "completed"
    assert (await client.post(SYNC, json={**new, "user_id": uid}, headers=sh())).status_code == 409
    assert (
        await client.post(SYNC, json={**new, "demo_grant_id": body["demo_grant_id"]}, headers=sh())
    ).status_code == 409
    assert (
        await client.post(SYNC, json={**new, "password_hash": body["password_hash"]}, headers=sh())
    ).status_code == 409
    fresh = await client.post(SYNC, json=new, headers=sh())
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["user_id"] != uid
    assert (
        await client.get("/api/v1/users/me", headers={"Authorization": "Bearer " + old_token})
    ).status_code == 401
    async with test_app.state.sessionmaker() as s:
        assert await s.get(User, uid) is None
        assert not (await s.scalars(select(AuthLog).where(AuthLog.user_id == uid))).all()
        assert (await s.scalars(select(Tombstone))).all()
        assert (await s.get(User, new["user_id"])).telegram_id is None


@pytest.mark.asyncio
async def test_non_test_account_or_real_auth_history_not_deletable(client, test_app, monkeypatch):
    await enable(test_app, monkeypatch)
    legacy = str(uuid4())
    expiry = datetime.now(UTC) + timedelta(days=7)
    async with test_app.state.sessionmaker() as s:
        s.add(
            User(
                id=legacy,
                email="legacytest",
                is_active=False,
                auth_generation=1,
                hashed_password=get_password_hash("A" * 32),
                subscription_expires_at=expiry,
            )
        )
        await s.commit()
    body = signup()
    grant = {
        "operation_id": str(uuid4()),
        "telegram_id": body["telegram_id"],
        "login": "legacytest",
        "expires_at": expiry.isoformat(),
        "demo_grant_id": body["demo_grant_id"],
        "revoked_generation": 1,
        "operator": "fixture",
    }
    assert (
        await client.post(
            f"/api/v1/users/admin/{legacy}/test-hard-delete", json=grant, headers=ah()
        )
    ).status_code == 404
    assert (await client.post(SYNC, json=body, headers=sh())).status_code == 200
    uid = body["user_id"]
    assert (await disable(client, uid)).status_code == 200
    async with test_app.state.sessionmaker() as s:
        s.add(AuthLog(user_id=uid, event_type="wallet_linked", provider="phantom", success=True))
        await s.commit()
    grant.update(login=body["login"], expires_at=body["expires_at"])
    assert (
        await client.post(f"/api/v1/users/admin/{uid}/test-hard-delete", json=grant, headers=ah())
    ).status_code == 409

@pytest.mark.asyncio
async def test_legacy_delete_is_absence_reservation_not_account_revocation(
    client, test_app, monkeypatch,
):
    await enable(test_app, monkeypatch)
    body = signup(login="legacyfixture")
    uid, tg = body["user_id"], body["telegram_id"]
    oid = str(uuid4())
    endpoint = f"/api/v1/users/admin/test-only/{uid}/hard-delete"
    approval = {
        "operation_id": oid, "telegram_id": tg, "login": body["login"],
        "expires_at": body["expires_at"], "demo_grant_id": body["demo_grant_id"],
        "revoked_generation": 0, "operator": "fixture",
    }
    assert (await client.post(endpoint, json=approval, headers=ih())).status_code == 403
    grant = await client.post(endpoint, json=approval, headers=ah())
    assert grant.status_code == 200 and grant.json()["legacy_grant_digest"] == body["demo_grant_id"]
    ident = {**identity(body, oid, 0), "legacy_grant_digest": body["demo_grant_id"]}
    assert (await client.post(SYNC, json=body, headers=sh())).status_code == 409
    assert (await client.post(DELETE + "/status", json=identity(body, oid, 1),
                              headers=ih())).status_code == 409
    assert (await client.post(DELETE + "/status", json={**ident, "legacy_grant_digest": "a"*64},
                              headers=ih())).status_code == 409
    commit = await client.post(
        DELETE + "/commit", json={**ident, "prepare_receipt_id": str(uuid4())}, headers=ih(),
    )
    assert commit.status_code == 200 and commit.json()["status"] == "core_deleted"
    finished = await client.post(
        DELETE + "/finalize", json={**ident, "test_deleted_receipt_id": str(uuid4())}, headers=ih(),
    )
    assert finished.status_code == 200 and finished.json()["status"] == "completed"
    assert (await client.post(SYNC, json=body, headers=sh())).status_code == 409
    # Same Telegram ID may register a new random identity, never resurrect the old UUID or grant.
    fresh = signup(tg=tg, login="freshfixture")
    assert (await client.post(SYNC, json=fresh, headers=sh())).status_code == 200
    async with test_app.state.sessionmaker() as session:
        assert await session.get(User, uid) is None
        assert await session.get(Tombstone, hashlib.sha256(uid.encode()).hexdigest()) is not None
    conflicted = {**approval, "operation_id": str(uuid4()), "login": fresh["login"],
                  "telegram_id": fresh["telegram_id"], "demo_grant_id": fresh["demo_grant_id"]}
    conflict = await client.post(endpoint, json=conflicted, headers=ah())
    assert conflict.status_code == 409
