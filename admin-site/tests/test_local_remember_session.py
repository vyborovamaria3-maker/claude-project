"""Actual Admin routes and shared session state; only isolated synthetic accounts."""
from __future__ import annotations

import contextlib
import os
import sqlite3
import tempfile
import time
import unittest
import uuid
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth import REMEMBER_TTL_SECONDS, verify_session
from app.security_v2 import totp_code

ORIGIN = "https://localhost:28444"
COOKIE = "potapoff_admin_session"
PASSWORD = "synthetic-example-password"
SECRET = "JBSWY3DPEHPK3PXP"
DSN = os.getenv("ADMIN_STATE_TEST_DSN", "").strip()


class RememberFixture:
    postgres = False

    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.username = "remember-" + uuid.uuid4().hex
        self.clock = int(time.time())
        self.stack.enter_context(patch.dict(os.environ, {
            "ADMIN_ENVIRONMENT": "test",
            "ADMIN_USERNAME": self.username,
            "ADMIN_PASSWORD": PASSWORD,
            "ADMIN_PASSWORD_HASH": "",
            "ADMIN_SESSION_SECRET": "x" * 64,
            "ADMIN_SECURE_COOKIE": "true",
            "ADMIN_ALLOWED_ORIGINS": ORIGIN,
            "ADMIN_ALLOWED_NETWORKS": "",
            "ADMIN_LOCAL_REMEMBER_ME": "1",
            "ADMIN_REQUIRE_MFA": "true",
            "ADMIN_REQUIRE_REAUTH": "true",
            "ADMIN_REQUIRE_NETWORK_ALLOWLIST": "false",
            "ADMIN_SESSION_BIND_USER_AGENT": "true",
            "ADMIN_SESSION_BIND_IP": "false",
            "ADMIN_TOTP_SECRET": SECRET,
            "ADMIN_IDLE_TIMEOUT_SECONDS": "300",
            "ADMIN_REAUTH_TTL_SECONDS": "60",
            "ADMIN_SESSION_TTL_SECONDS": "28800",
            "POTAPOFF_LOCAL_TELEGRAM_TEST_MODE": "1",
            "ADMIN_DATA_SOURCES": "[]",
            "ADMIN_LOG_SOURCES": "[]",
            "ADMIN_SOURCES_FILE": "",
            "ADMIN_LOGS_FILE": "",
            "ADMIN_INTELLIGENCE_BACKEND": "sqlite",
            "ADMIN_INTELLIGENCE_DB": str(self.root / "intelligence.sqlite"),
            "ADMIN_STATE_POSTGRES_DSN": DSN if self.postgres else "",
            "ADMIN_PG_SCHEMA_MODE": "legacy",
            "ADMIN_WEB_WORKERS": "1",
            "ADMIN_AUDIT_DB": str(self.root / "local.sqlite"),
            "SOLANA_RPC_URL": "http://localhost:8899",
        }))
        from app.main_admin import create_app

        self.app = create_app()
        self.client = self.new_client(self.app)
        self.stack.enter_context(patch("app.security_v2.time.time", side_effect=lambda: self.clock))

    def new_client(self, app, **kwargs):
        return self.stack.enter_context(TestClient(
            app, base_url=ORIGIN, headers={"Origin": ORIGIN, "User-Agent": "Synthetic Browser/1"}, **kwargs,
        ))

    def login(self, client=None, remember=True, password=PASSWORD):
        c = self.client if client is None else client
        return c.post("/api/login", json={"username": self.username, "password": password, "remember_me": remember})

    def mfa(self, client=None, code=None):
        c = self.client if client is None else client
        return c.post("/api/security/mfa/verify", json={"code": code or totp_code(SECRET, at=self.clock)})

    def complete(self):
        self.assertEqual(self.login().status_code, 200)
        old = self.client.cookies.get(COOKIE)
        r = self.mfa()
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(r.json()["remembered"])
        return old, r

    def row_change(self, query, nonce):
        if self.postgres:
            import psycopg

            with psycopg.connect(DSN) as db:
                db.execute(query.replace("?", "%s"), (nonce,))
        else:
            with contextlib.closing(sqlite3.connect(self.app.state.settings.audit_db_path)) as db:
                db.execute(query, (nonce,))
                db.commit()

    def test_password_mfa_rotation_and_seven_day_cookie(self):
        c = self.client
        self.assertEqual(self.login(password="incorrect").status_code, 401)
        self.assertIsNone(c.cookies.get(COOKIE))
        r = self.login()
        self.assertIn("Max-Age=300", r.headers["set-cookie"])
        old = c.cookies.get(COOKIE)
        self.assertEqual(c.get("/api/me").status_code, 428)
        wrong = "000000" if totp_code(SECRET, at=self.clock) != "000000" else "111111"
        self.assertEqual(self.mfa(code=wrong).status_code, 401)
        self.assertEqual(c.cookies.get(COOKIE), old)
        r = self.mfa()
        self.assertEqual(r.status_code, 200, r.text)
        cookie = r.headers["set-cookie"].lower()
        for attr in ("max-age=604800", "httponly", "secure", "samesite=strict", "path=/"):
            self.assertIn(attr, cookie)
        self.assertNotEqual(c.cookies.get(COOKIE), old)
        p = verify_session(self.app.state.settings, c.cookies.get(COOKIE))
        self.assertEqual(p["exp"] - p["iat"], REMEMBER_TTL_SECONDS)
        self.assertEqual(p["remember_mode"], "verified")
        self.assertEqual(c.get("/api/me").status_code, 200)
        self.assertEqual(self.mfa().status_code, 401)  # consumed TOTP
        self.assertEqual(self.new_client(self.app, cookies={COOKIE: old}).get("/api/me").status_code, 401)
        self.assertNotIn(PASSWORD, cookie)
        self.assertNotIn(SECRET, cookie)

    def test_browser_cookie_reopen_no_sliding_and_absolute_expiry(self):
        self.complete()
        p = verify_session(self.app.state.settings, self.client.cookies.get(COOKIE))
        jar = MozillaCookieJar(str(self.root / "browser.cookies"))
        for item in self.client.cookies.jar:
            jar.set_cookie(item)
        jar.save(ignore_discard=False, ignore_expires=False)
        self.clock += 6 * 86400
        reopened_jar = MozillaCookieJar(str(self.root / "browser.cookies"))
        reopened_jar.load(ignore_discard=False, ignore_expires=False)
        reopened = self.new_client(self.app, cookies=reopened_jar)
        r = reopened.get("/api/me")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["expires_at"], p["exp"])
        self.assertNotIn("set-cookie", r.headers)
        self.clock = p["exp"]
        self.assertEqual(reopened.get("/api/me").status_code, 401)

    def test_short_default_idle_unchanged(self):
        r = self.login(remember=False)
        self.assertIn("Max-Age=28800", r.headers["set-cookie"])
        self.assertEqual(self.mfa().status_code, 200)
        self.clock += 301
        self.assertEqual(self.client.get("/api/me").status_code, 401)

    def test_real_test_delete_and_demo_stepup(self):
        self.complete()
        c = self.client
        route = "/api/users/potapoff/users/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/test-hard-delete"
        demo = "/api/subscription-settings/telegram-test"
        self.assertEqual(c.post(route, json={}).status_code, 428)
        self.assertEqual(c.put(demo, json={}).status_code, 428)
        self.assertEqual(c.post("/api/security/reauth", json={"password": PASSWORD, "code": totp_code(SECRET, at=self.clock)}).status_code, 401)
        self.clock += 60
        self.assertEqual(c.post("/api/security/reauth", json={"password": PASSWORD, "code": totp_code(SECRET, at=self.clock)}).status_code, 200)
        # Invalid body proves step-up is no longer the blocker; never mutate user data.
        self.assertNotEqual(c.post(route, json={}).status_code, 428)
        self.clock += 61
        self.assertEqual(c.post(route, json={}).status_code, 428)

    def test_shared_replica_logout_revokes(self):
        old, _ = self.complete()
        from app.main_admin import create_app

        if self.postgres:
            os.environ["ADMIN_AUDIT_DB"] = str(self.root / "second.sqlite")
        other = self.new_client(create_app(), cookies=self.client.cookies)
        self.assertEqual(other.get("/api/me").status_code, 200)
        self.assertEqual(self.new_client(self.app, cookies={COOKIE: old}).get("/api/me").status_code, 401)
        self.assertEqual(other.post("/api/logout").status_code, 200)
        self.assertEqual(self.client.get("/api/me").status_code, 401)
        self.assertIsNone(other.cookies.get(COOKIE))

    def test_missing_row_and_binding_fail_closed(self):
        self.complete()
        p = verify_session(self.app.state.settings, self.client.cookies.get(COOKIE))
        self.row_change("DELETE FROM admin_security_sessions WHERE nonce=?", p["nonce"])
        self.assertEqual(self.client.get("/api/me").status_code, 401)
        self.clock += 60
        self.complete()
        p = verify_session(self.app.state.settings, self.client.cookies.get(COOKIE))
        self.row_change("UPDATE admin_security_sessions SET user_agent_hash=NULL WHERE nonce=?", p["nonce"])
        self.assertEqual(self.client.get("/api/me").status_code, 401)

    def test_origin_host_and_device_binding(self):
        self.complete()
        c = self.client
        self.assertEqual(c.post("/api/logout", headers={"Origin": "https://evil.test"}).status_code, 403)
        self.assertEqual(c.post("/api/logout", headers={"Origin": ""}).status_code, 403)
        self.assertEqual(c.get("/api/me", headers={"Host": "evil.test"}).status_code, 403)
        self.assertEqual(c.get("/api/me").status_code, 200)
        self.assertEqual(c.get("/api/me", headers={"User-Agent": "Other Browser"}).status_code, 401)
        self.assertEqual(c.get("/api/me").status_code, 401)

    def test_local_capability_and_feature_off(self):
        c = self.client
        self.assertTrue(c.get("/api/login/options").json()["remember_me_available"])
        self.assertFalse(c.get("/api/login/options", headers={"Host": "evil.test"}).json()["remember_me_available"])
        with patch.dict(os.environ, {"ADMIN_LOCAL_REMEMBER_ME": "0"}):
            self.assertEqual(self.login().status_code, 403)
            self.assertEqual(self.login(remember=False).status_code, 200)
        self.complete()
        with patch.dict(os.environ, {"ADMIN_LOCAL_REMEMBER_ME": "0"}):
            self.assertFalse(c.get("/api/login/options").json()["remember_me_available"])
            self.assertEqual(c.get("/api/me").status_code, 401)

    def test_pending_expiration_and_password_rotation(self):
        self.assertEqual(self.login().status_code, 200)
        self.clock += 300
        self.assertEqual(self.mfa().status_code, 401)
        self.complete()
        self.app.state.settings.admin_password = "rotated-synthetic-password"
        self.assertEqual(self.client.get("/api/me").status_code, 401)

    def test_invalid_remember_value_not_coerced(self):
        self.assertEqual(self.login(remember="yes").status_code, 422)


class RememberSQLiteTests(RememberFixture, unittest.TestCase):
    pass


@unittest.skipUnless(DSN, "ADMIN_STATE_TEST_DSN is not configured")
class RememberPostgresTests(RememberFixture, unittest.TestCase):
    postgres = True
