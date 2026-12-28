"""DEMO has a single MFA-verified session-only permission, not a general auth bypass."""
from __future__ import annotations

import base64
import secrets
import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.security_v2 import totp_code
from app.telegram_test_demo_store import initialize

ORIGIN = "https://localhost:28444"
ROUTE = "/api/subscription-settings/telegram-test"
HEADERS = {"Origin": ORIGIN, "Sec-Fetch-Site": "same-origin"}


def test_only_test_demo_put_after_verified_mfa_does_not_require_step_up(monkeypatch, tmp_path: Path):
    # Every credential, DB, and policy used in this test is an independent fixture.
    for name in list(__import__("os").environ):
        if name.startswith(("ADMIN_", "POTAPOFF_", "SUBSCRIPTION_")):
            monkeypatch.delenv(name, raising=False)

    password = secrets.token_urlsafe(27)
    secret = base64.b32encode(secrets.token_bytes(20)).decode("ascii")
    settings = {
        "ADMIN_APP_NAME": "Test fixture",
        "ADMIN_ENVIRONMENT": "test",
        "ADMIN_USERNAME": "test_admin",
        "ADMIN_PASSWORD": password,
        "ADMIN_TOTP_SECRET": secret,
        "ADMIN_REQUIRE_MFA": "true",
        "ADMIN_REQUIRE_REAUTH": "true",
        "ADMIN_SESSION_SECRET": secrets.token_hex(40),
        "ADMIN_SESSION_COOKIE": "fixture",
        "ADMIN_SECURE_COOKIE": "true",
        "ADMIN_ALLOWED_ORIGINS": ORIGIN,
        "ADMIN_REQUIRE_NETWORK_ALLOWLIST": "false",
        "ADMIN_AUDIT_DB": str(tmp_path / "audit.sqlite3"),
        "ADMIN_INTELLIGENCE_DB": str(tmp_path / "intel.sqlite3"),
        "ADMIN_DATA_SOURCES": "[]",
        "ADMIN_LOGS": "[]",
        "SOLANA_RPC_URL": "http://127.0.0.1:10100/disabled",
        "POTAPOFF_LOCAL_TELEGRAM_TEST_MODE": "1",
        "POTAPOFF_TELEGRAM_TEST_CONTROL_DIR": str(tmp_path / "control"),
    }
    for key, value in settings.items():
        monkeypatch.setenv(key, value)

    initialize(tmp_path / "control")
    from app.main_admin import create_app
    from app import subscription_admin

    async def prohibit_network(*_args, **_kwargs):
        raise AssertionError("Unexpected call to business subscription backend")

    monkeypatch.setattr(subscription_admin, "_backend_request", prohibit_network)
    app = create_app()
    with TestClient(app, base_url=ORIGIN) as client:
        def update(enabled=True, revision=0, route=ROUTE, method="PUT", headers=HEADERS):
            return client.request(method, route, json={"enabled": enabled, "expected_revision": revision}, headers=headers)

        def stepup(response):
            assert response.status_code == 428
            assert response.json()["code"] == "reauth_required"

        assert update().status_code == 401
        assert client.post("/api/login", json={"username": "test_admin", "password": password}, headers=HEADERS).status_code == 200
        first = update()
        assert first.status_code == 428 and first.json()["code"] == "mfa_required"
        assert client.post("/api/security/mfa/verify", json={"code": totp_code(secret)}, headers=HEADERS).status_code == 200
        assert client.get(ROUTE).json()["enabled"] is False
        assert update(headers={}).status_code == 403
        assert update(headers={"Origin": "https://example.invalid", "Sec-Fetch-Site": "same-origin"}).status_code == 403
        assert update(headers={"Origin": ORIGIN, "Sec-Fetch-Site": "cross-site"}).status_code == 403
        assert client.put(ROUTE, json={"enabled": True, "expected_revision": 0, "monthly_price_usdt": "1"}, headers=HEADERS).status_code == 422

        stepup(update(route="/api/subscription-settings"))
        stepup(update(route=ROUTE + "/prices"))
        stepup(update(method="POST"))

        enabled = update()
        assert enabled.status_code == 200 and enabled.json()["enabled"] and enabled.json()["revision"] == 1
        assert enabled.json()["payments_enabled"] is False
        assert update(False, revision=0).status_code == 409
        disabled = update(False, revision=1)
        assert disabled.status_code == 200 and not disabled.json()["enabled"] and disabled.json()["revision"] == 2
        stepup(update(route="/api/subscription-settings"))
        assert update(False, revision=2).json()["revision"] == 2

        logs = [row for row in app.state.audit.list() if row["action"] == "telegram_test_demo_update"]
        assert [row["details"]["revision"] for row in logs] == [2, 2, 1]
        assert all(row["username"] == "test_admin" and row["success"] for row in logs)

        monkeypatch.setenv("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE", "0")
        stepup(update(revision=2))
        assert client.get(ROUTE).status_code == 404
        monkeypatch.setenv("POTAPOFF_LOCAL_TELEGRAM_TEST_MODE", "1")
        # Tariffs must retain step-up and persist exact strings independently of
        # the DEMO switch even though both controls share the test policy DB.
        prices_route = ROUTE + "/prices"
        initial = client.get(prices_route)
        assert initial.status_code == 200 and initial.json()["revision"] == 0
        prices = {"monthly_price_sol": "0.123456789", "monthly_price_usdt": "19.000001", "expected_revision": 0}
        stepup(client.put(prices_route, json=prices, headers=HEADERS))
        proof = totp_code(secret, at=int(time.time()) + 30)
        assert client.post("/api/security/reauth", json={"password": password, "code": proof}, headers=HEADERS).status_code == 200
        saved = client.put(prices_route, json=prices, headers=HEADERS)
        assert saved.status_code == 200 and saved.json()["revision"] == 1
        assert saved.json()["monthly_price_sol"] == prices["monthly_price_sol"]
        assert saved.json()["monthly_price_usdt"] == prices["monthly_price_usdt"]
        assert client.get(prices_route).json() == saved.json()
        assert client.put(prices_route, json=prices, headers=HEADERS).status_code == 409
        assert client.get(ROUTE).json()["enabled"] is False
        assert client.post("/api/logout", headers=HEADERS).is_success
        assert update(revision=2).status_code == 401
