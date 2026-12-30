"""Actual Control Center MFA/reauth routes and distinct private bridge fixtures."""
from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
from fastapi.testclient import TestClient

from app.security_v2 import totp_code


class CoreSource:
    def __init__(self, uid, legacy=False):
        self.uid = uid
        self.config = SimpleNamespace(id="potapoff", kind="postgres", role="core", schema="public")
        self.row = {"id": uid, "email": "fixture", "is_active": False,
                    "is_superuser": False, "auth_generation": 1}
        if legacy:
            self.row = None

    @contextlib.contextmanager
    def connect(self):
        yield self

    def execute(self, query, params):
        assert 'WHERE id=%s' in query and params == (UUID(self.uid),)
        return SimpleNamespace(fetchone=lambda: self.row)


def test_hard_delete_admin_requires_mfa_reauth_and_explicit_confirmation(tmp_path):
    _exercise_hard_delete(tmp_path, False)


def test_legacy_test_only_delete_requires_mfa_reauth_and_confirmation(tmp_path):
    _exercise_hard_delete(tmp_path, True)


def _exercise_hard_delete(tmp_path, legacy):
    uid = str(uuid4())
    oid = str(uuid4())
    root = Path(tmp_path)
    (root / "sources.json").write_text("[]", encoding="utf-8")
    (root / "logs.json").write_text("[]", encoding="utf-8")
    projection = root / "test.sqlite3"
    now = datetime.now(UTC)
    with sqlite3.connect(projection) as db:
        db.executescript("""
        CREATE TABLE test_projection_meta(scope TEXT);
        CREATE TABLE users(id TEXT,email TEXT,telegram_id TEXT,is_superuser INTEGER,
                           subscription_expires_at TEXT);
        CREATE TABLE auth_logs(user_id TEXT,telegram_id TEXT,event_type TEXT,provider TEXT,
             success INTEGER,telegram_identity_source TEXT,created_at TEXT);
        CREATE TABLE subscription_orders(order_id TEXT,telegram_user_id TEXT,login TEXT,
             currency TEXT,status TEXT,total_amount INTEGER,access_days INTEGER,paid_at TEXT);
        """)
        db.execute("INSERT INTO test_projection_meta VALUES('telegram-test-only')")
        db.execute("INSERT INTO users VALUES(?,?,?,?,?)", (
            UUID(uid).hex, "fixture", "123", 0, (now + timedelta(days=7)).isoformat(),
        ))
        db.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?)", (
            UUID(uid).hex, "123", "telegram_login", "telegram", 1, "signed_init_data",
            now.isoformat(),
        ))
        db.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?)", (
            "a" * 64, "123", "fixture", "DEMO", "paid", 0, 7, now.isoformat(),
        ))

    @contextlib.contextmanager
    def test_connect():
        with sqlite3.connect(projection.as_uri() + "?mode=ro", uri=True) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA query_only=ON")
            yield db

    core = CoreSource(uid, legacy)
    generation = 0 if legacy else 1
    legacy_fields = {"legacy_grant_digest": "a" * 64} if legacy else {}
    test = SimpleNamespace(
        config=SimpleNamespace(id="telegram-test", kind="sqlite", role="test-miniapp"),
        connect=test_connect,
    )
    registry = SimpleNamespace(get=lambda name: {"potapoff": core, "telegram-test": test}[name])
    secret = "JBSWY3DPEHPK3PXP"
    core_key = "fixture-core-delete-" + "a" * 40
    test_key = "fixture-test-admin-" + "b" * 40
    env = {
        "ADMIN_SESSION_SECRET": "s" * 64,
        "ADMIN_PASSWORD": "fixture-password",
        "ADMIN_USERNAME": "admin",
        "ADMIN_SECURE_COOKIE": "false",
        "ADMIN_ENVIRONMENT": "test",
        "ADMIN_AUDIT_DB": str(root / "control.db"),
        "ADMIN_SOURCES_FILE": str(root / "sources.json"),
        "ADMIN_LOGS_FILE": str(root / "logs.json"),
        "ADMIN_ALLOWED_ORIGINS": "http://testserver",
        "ADMIN_REQUIRE_MFA": "true",
        "ADMIN_TOTP_SECRET": secret,
        "ADMIN_REQUIRE_REAUTH": "true",
        "ADMIN_REAUTH_TTL_SECONDS": "60",
        "ADMIN_SESSION_BIND_IP": "false",
        "ADMIN_SESSION_BIND_USER_AGENT": "true",
        "ADMIN_REQUIRE_NETWORK_ALLOWLIST": "false",
        "POTAPOFF_USER_ACCESS_ADMIN_KEY": "fixture-access-" + "c" * 40,
        "POTAPOFF_USER_ACCESS_PROTECTED_IDS": "",
        "POTAPOFF_LOCAL_TELEGRAM_TEST_MODE": "1",
        "POTAPOFF_TEST_HARD_DELETE_SCOPE": "local-telegram-test",
        "POTAPOFF_TEST_DELETE_CORE_ADMIN_KEY": core_key,
        "POTAPOFF_TEST_DELETE_BRIDGE_KEY": test_key,
        "POTAPOFF_TEST_DELETE_BRIDGE_URL": "http://127.0.0.1:9999",
        "POTAPOFF_TEST_DELETE_ISSUER_KEY": "",
        "ADMIN_STATE_POSTGRES_DSN": "",
        "ADMIN_WEB_WORKERS": "1",
        "SOLANA_RPC_URL": "http://localhost:8899",
    }
    calls = []
    real_client = httpx.AsyncClient

    def handler(request):
        calls.append((request.method, request.url.path))
        path = request.url.path
        expected_core = (f"/admin/test-only/{uid}/hard-delete" if legacy
                         else f"/admin/{uid}/test-hard-delete")
        if path.endswith(expected_core):
            assert request.headers["X-Test-Account-Delete-Admin-Key"] == core_key
            assert "X-Test-Account-Delete-Issuer-Key" not in request.headers
            body = json.loads(request.content)
            assert body["operation_id"] == oid and body["revoked_generation"] == generation
            assert body["demo_grant_id"] == "a" * 64 and body["telegram_id"] == "123"
            return httpx.Response(200, json={
                "operation_id": oid, "user_id": uid, "revoked_generation": generation,
                "status": "authorized", **legacy_fields,
            })
        if path.endswith("/hard-delete/prepare"):
            assert request.headers["X-Test-Hard-Delete-Admin-Key"] == test_key
            assert "X-Test-Account-Delete-Issuer-Key" not in request.headers
            assert json.loads(request.content)["operation_id"] == oid
            assert json.loads(request.content).get("legacy_grant_digest") == legacy_fields.get("legacy_grant_digest")
            return httpx.Response(200, json={
                "operation_id": oid, "user_id": uid, "revoked_generation": generation,
                "status": "pending", **legacy_fields,
            })
        if path.endswith(f"/{oid}/status"):
            assert request.headers["X-Test-Account-Delete-Admin-Key"] == core_key
            return httpx.Response(200, json={
                "operation_id": oid, "revoked_generation": generation, "status": "core_deleted",
            })
        if path.endswith("/hard-delete/reconcile"):
            assert request.headers["X-Test-Hard-Delete-Admin-Key"] == test_key
            assert json.loads(request.content) == {"operation_id": oid}
            return httpx.Response(200, json={"operation_id": oid, "status": "completed"})
        raise AssertionError("Unexpected private bridge route")

    def fixture_client(**kwargs):
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    with patch.dict(os.environ, env), patch(
        "app.test_hard_delete_admin.httpx.AsyncClient", side_effect=fixture_client,
    ):
        from app.main_admin import create_app
        client = TestClient(create_app(), headers={"origin": "http://testserver"})
        client.app.state.registry = registry
        source = "telegram-test" if legacy else "potapoff"
        path = f"/api/users/{source}/users/{uid}/test-hard-delete"
        body = {"operation_id": oid, "confirm_user_id": uid, "expected_generation": generation}
        assert client.post(path, json=body).status_code == 401
        assert client.post("/api/login", json={
            "username": "admin", "password": "fixture-password",
        }).status_code == 200
        assert client.post(path, json=body).json()["code"] == "mfa_required"
        assert client.post("/api/security/mfa/verify", json={
            "code": totp_code(secret),
        }).status_code == 200
        assert client.post(path, json=body).json()["code"] == "reauth_required"
        assert client.post("/api/security/reauth", json={
            "password": "fixture-password",
            "code": totp_code(secret, at=int(time.time()) + 30),
        }).status_code == 200
        assert client.post(path, json={**body, "confirm_user_id": str(uuid4())}).status_code == 403
        assert client.post(path, json={**body, "expected_generation": 2}).status_code == (403 if legacy else 409)
        assert calls == []
        assert client.get(path + "-eligibility").json() == {"eligible": True}
        result = client.post(path, json=body)
        assert result.status_code == 202 and result.json()["status"] == "pending"
        assert len(calls) == 2
        status = f"/api/users/test-hard-delete-operations/{oid}"
        assert client.get(status).json()["status"] == "core_deleted"
        assert client.post(status + "/reconcile", json={
            "confirm_operation_id": str(uuid4()),
        }).status_code == 403
        result = client.post(status + "/reconcile", json={"confirm_operation_id": oid})
        assert result.status_code == 200 and result.json()["status"] == "completed"
        assert len(calls) == 4
        actions = client.get("/api/audit").json()["rows"]
        assert any(x["action"] == "test_hard_delete_reconcile" and x["success"] for x in actions)
        client.close()

