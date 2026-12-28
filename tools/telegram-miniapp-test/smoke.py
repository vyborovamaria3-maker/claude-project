"""Offline only: check shared DEMO control and deny paid/test checkout routes."""
import importlib.util
import os
from pathlib import Path
import secrets
import sys
import tempfile

root = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(root/"solana-launcher/backend"), str(root/"admin-site/app")]

from telegram_test_demo_store import initialize, set_enabled
from fastapi.testclient import TestClient

with tempfile.TemporaryDirectory(prefix="miniapp-test-run-") as name:
    directory = Path(name)
    (directory/"isolated-test-only").write_text("fixture")
    control = directory/"control"
    os.environ.update(
        POTAPOFF_LOCAL_TELEGRAM_TEST_MODE="1",
        POTAPOFF_TELEGRAM_TEST_CONTROL_DIR=str(control),
        MINIAPP_TEST_RUN_DIR=name,
        MINIAPP_TEST_SECRET=secrets.token_urlsafe(55),
        TELEGRAM_BOT_TOKEN="123:fixture-only",
        SUBSCRIPTION_INTERNAL_KEY=secrets.token_urlsafe(40),
        SUBSCRIPTION_ADMIN_KEY=secrets.token_urlsafe(40),
        ENVIRONMENT="test",
    )
    initialize(control)
    spec = importlib.util.spec_from_file_location("fixture_backend", Path(__file__).with_name("miniapp_test_backend.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with TestClient(module.app, base_url="http://127.0.0.1:8311") as client:
        assert client.get("/health").json()["scope"] == "telegram-test-auth-demo-only"
        headers = {"X-API-Key": os.environ["SUBSCRIPTION_INTERNAL_KEY"]}
        route = "/api/v1/subscriptions/settings"
        assert client.get(route, headers=headers).json()["free_demo_enabled"] is False
        set_enabled(control, True, 0)
        response = client.get(route, headers=headers).json()
        assert response["free_demo_enabled"] is True
        assert response["monthly_price_sol"] == response["monthly_price_usdt"] == "0"
        assert client.post("/api/v1/subscriptions/orders", headers=headers,
                           json={"currency": "SOL", "total_amount": 1}).status_code == 403
        assert client.get("/api/v1/web-subscriptions/settings", headers=headers).status_code == 403
print("PASS: isolated TEST backend; persisted DEMO toggle, no paid transactions")
