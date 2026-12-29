from __future__ import annotations

import contextlib
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.security_v2 import totp_code
from app.user_access_policy import canonical_account


class Source:
    def __init__(self, uid):
        self.config = SimpleNamespace(id="potapoff", kind="postgres", role="core", schema="public")
        self.row = {"id": uid, "email": "fixture@example.test", "is_active": True,
                    "is_superuser": False, "auth_generation": 0}
        self.calls = 0

    @contextlib.contextmanager
    def connect(self):
        yield self

    def execute(self, query, params):
        assert 'WHERE id=%s' in query
        assert params == (UUID(self.row["id"]),)
        self.calls += 1
        return SimpleNamespace(fetchone=lambda: self.row)


class UserAccessAdminTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        (root / "sources.json").write_text("[]", encoding="utf-8")
        (root / "logs.json").write_text("[]", encoding="utf-8")
        self.secret = "JBSWY3DPEHPK3PXP"
        self.env = patch.dict(os.environ, {
            "ADMIN_SESSION_SECRET": "s" * 64,
            "ADMIN_PASSWORD": "correct-password",
            "ADMIN_USERNAME": "admin",
            "ADMIN_SECURE_COOKIE": "false",
            "ADMIN_ENVIRONMENT": "test",
            "ADMIN_AUDIT_DB": str(root / "control.db"),
            "ADMIN_SOURCES_FILE": str(root / "sources.json"),
            "ADMIN_LOGS_FILE": str(root / "logs.json"),
            "ADMIN_ALLOWED_ORIGINS": "http://testserver",
            "ADMIN_REQUIRE_MFA": "true",
            "ADMIN_TOTP_SECRET": self.secret,
            "ADMIN_REQUIRE_REAUTH": "true",
            "ADMIN_REAUTH_TTL_SECONDS": "60",
            "ADMIN_SESSION_BIND_IP": "false",
            "ADMIN_SESSION_BIND_USER_AGENT": "true",
            "ADMIN_REQUIRE_NETWORK_ALLOWLIST": "false",
            "POTAPOFF_USER_ACCESS_ADMIN_KEY": "fixture-admin-access-" + "a" * 36,
            "POTAPOFF_USER_ACCESS_PROTECTED_IDS": "",
            "ADMIN_STATE_POSTGRES_DSN": "",
            "ADMIN_WEB_WORKERS": "1",
            "SOLANA_RPC_URL": "http://localhost:8899",
        })
        self.env.start()
        from app.main_admin import create_app

        self.client = TestClient(create_app(), headers={"origin": "http://testserver"})
        self.uid = str(uuid4())
        self.source = Source(self.uid)
        self.client.app.state.registry = SimpleNamespace(get=lambda _id: self.source)
        self.path = f"/api/users/potapoff/users/{self.uid}/access"
        self.body = {"active": False, "expected_active": True, "expected_generation": 0}

    def tearDown(self):
        self.client.close()
        self.env.stop()
        self.tmp.cleanup()

    def login(self):
        self.assertEqual(self.client.post(
            "/api/login", json={"username": "admin", "password": "correct-password"}
        ).status_code, 200)

    def verify_mfa(self):
        self.assertEqual(self.client.post(
            "/api/security/mfa/verify", json={"code": totp_code(self.secret)}
        ).status_code, 200)

    def reauth(self):
        self.assertEqual(self.client.post(
            "/api/security/reauth",
            json={"password": "correct-password", "code": totp_code(
                self.secret, at=int(time.time()) + 30
            )},
        ).status_code, 200)

    def test_requires_mfa_reauth_canonical_source_and_audits(self):
        with patch("app.user_access_admin._change_backend", new_callable=AsyncMock) as backend:
            backend.return_value = {"id": self.uid, "active": False, "generation": 1, "changed": True}
            self.assertEqual(self.client.put(self.path, json=self.body).status_code, 401)
            self.login()
            self.assertEqual(self.client.put(self.path, json=self.body).json()["code"], "mfa_required")
            self.verify_mfa()
            self.assertEqual(self.client.put(self.path, json=self.body).json()["code"], "reauth_required")
            self.reauth()
            self.assertEqual(self.client.put(
                self.path.replace("/potapoff/", "/telegram-test/"), json=self.body
            ).status_code, 403)
            self.assertEqual(self.client.put(
                self.path, json=self.body, headers={"origin": "https://invalid.test"}
            ).status_code, 403)
            self.assertEqual(self.client.put(
                self.path, json={**self.body, "expected_generation": 4}
            ).status_code, 409)
            backend.assert_not_awaited()
            result = self.client.put(self.path, json=self.body)
            self.assertEqual(result.status_code, 200, result.text)
            backend.assert_awaited_once()
            actions = self.client.get("/api/audit").json()["rows"]
            self.assertTrue(any(x["action"] == "user_access_disable" and x["success"] for x in actions))

    def test_read_only_and_protected_account_projection(self):
        self.assertEqual(canonical_account(self.source, "users", self.source.row)["id"], self.uid)
        for table in ("telegram_users", "app_users"):
            self.assertIsNone(canonical_account(self.source, table, self.source.row))
        self.assertIsNone(canonical_account(
            self.source, "users", {**self.source.row, "is_superuser": True}
        ))
        self.assertIsNone(canonical_account(
            self.source, "users", {**self.source.row, "auth_generation": None}
        ))
        self.source.config.id = "telegram-test"
        self.assertIsNone(canonical_account(self.source, "users", self.source.row))
