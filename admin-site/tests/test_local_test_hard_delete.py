"""Synthetic exact TEST projection eligibility; no real records."""
import sqlite3
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import tempfile
import unittest
from pathlib import Path
from fastapi import HTTPException

from app.test_hard_delete_admin import _read_test


def fixture(tmp_path):
    uid = uuid4()
    path = tmp_path / "test.sqlite3"
    now = datetime.now(UTC)
    with sqlite3.connect(path) as db:
        db.executescript("""
        CREATE TABLE test_projection_meta(scope TEXT);
        CREATE TABLE users(id TEXT,email TEXT,telegram_id TEXT,is_superuser INTEGER,subscription_expires_at TEXT);
        CREATE TABLE auth_logs(user_id TEXT,telegram_id TEXT,event_type TEXT,provider TEXT,success INTEGER,
                               telegram_identity_source TEXT,created_at TEXT);
        CREATE TABLE subscription_orders(order_id TEXT,telegram_user_id TEXT,login TEXT,currency TEXT,
                                        status TEXT,total_amount INTEGER,access_days INTEGER,paid_at TEXT);
        """)
        db.execute("INSERT INTO test_projection_meta VALUES(?)", ("telegram-test-only",))
        db.execute("INSERT INTO users VALUES(?,?,?,?,?)", (uid.hex, "fixture", "123", 0, (now+timedelta(days=7)).isoformat()))
        db.execute("INSERT INTO auth_logs VALUES(?,?,?,?,?,?,?)", (
            uid.hex, "123", "telegram_login", "telegram", 1, "signed_init_data", now.isoformat()))
        db.execute("INSERT INTO subscription_orders VALUES(?,?,?,?,?,?,?,?)", (
            "a"*64, "123", "fixture", "DEMO", "paid", 0, 7, now.isoformat()))
    @contextmanager
    def connect():
        with sqlite3.connect(path.as_uri()+"?mode=ro", uri=True) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA query_only=ON")
            yield db
    source = SimpleNamespace(config=SimpleNamespace(id="telegram-test", kind="sqlite", role="test-miniapp"), connect=connect)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(registry=SimpleNamespace(get=lambda _:source))))
    return uid, request, path


class TestExactSignedProjection(unittest.TestCase):
    def test_exact_signed_uuid_and_free_demo(self):
        with tempfile.TemporaryDirectory() as directory:
            uid, req, _ = fixture(Path(directory))
            result = _read_test(req, uid)
            self.assertEqual(result["telegram_id"], "123")
            self.assertEqual(result["login"], "fixture")
            self.assertEqual(result["demo_grant_id"], "a"*64)
            with self.assertRaises(HTTPException):
                _read_test(req, uuid4())

    def test_untrusted_or_ambiguous_test_scope_rejected(self):
        for sql in (
            "UPDATE test_projection_meta SET scope='production'",
            "UPDATE users SET is_superuser=1",
            "UPDATE auth_logs SET telegram_identity_source=NULL",
            "UPDATE auth_logs SET telegram_id='999'",
            "UPDATE subscription_orders SET total_amount=1",
            "UPDATE subscription_orders SET currency='SOL'",
            "INSERT INTO subscription_orders SELECT * FROM subscription_orders",
            "INSERT INTO auth_logs SELECT * FROM auth_logs",
        ):
            with self.subTest(sql=sql), tempfile.TemporaryDirectory() as directory:
                uid, req, path = fixture(Path(directory))
                with sqlite3.connect(path) as db:
                    db.execute(sql)
                with self.assertRaises(HTTPException) as exc:
                    _read_test(req, uid)
                self.assertEqual(exc.exception.status_code, 409)
