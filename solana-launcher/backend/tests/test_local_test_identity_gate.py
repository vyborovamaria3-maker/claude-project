#!/usr/bin/env python3
"""Dependency-free local candidate proof: real SQLite trigger DDL + pure validation."""

import ast
import importlib.util
import pathlib
import sqlite3
import tempfile
import threading
import unittest
from datetime import UTC, datetime, timedelta

source = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("policy", source / "app/core/test_local_accounts.py")
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)
tree = ast.parse((source / "alembic/versions/0039_test_local_accounts.py").read_text())
constants = {}
for stmt in tree.body:
    if isinstance(stmt, ast.Assign) and isinstance(stmt.targets[0], ast.Name):
        n = stmt.targets[0].id
        if n.startswith(("PG_", "SQLITE_")):
            constants[n] = eval(
                compile(ast.Expression(stmt.value), "<migration constants>", "eval"),
                {"__builtins__": {}},
                constants,
            )
DDL = """
CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,telegram_id TEXT,is_active INTEGER);
CREATE TABLE subscription_orders(payload TEXT PRIMARY KEY,login TEXT,telegram_user_id INTEGER);
CREATE TABLE test_credential_syncs(request_id TEXT PRIMARY KEY,user_id TEXT UNIQUE,
 telegram_id TEXT UNIQUE,login_key TEXT UNIQUE,demo_grant_id TEXT UNIQUE,credential_digest TEXT);
CREATE TABLE test_account_deletion_ops(operation_id TEXT PRIMARY KEY,
 user_id TEXT,telegram_id TEXT,login_key TEXT,state TEXT);
CREATE TABLE test_deleted_identities(uuid_digest TEXT PRIMARY KEY,
 request_digest TEXT,grant_digest TEXT,credential_digest TEXT);
"""
UID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
NEW = "00000000-0000-4000-8000-000000000001"
OTHER = "00000000-0000-4000-8000-000000000002"


def db_init(db):
    db.executescript(DDL)
    db.executescript(constants["SQLITE_INSERT"])
    db.executescript(constants["SQLITE_UPDATE"])
    db.executescript(constants["SQLITE_ORDER_INSERT"])
    db.executescript(constants["SQLITE_ORDER_UPDATE"])


class PurePolicy(unittest.TestCase):
    def test_scope_default_public_and_loopback(self):
        for url in ("https://localhost:28443", "http://127.0.0.1:8080", "https://[::1]:28443/"):
            self.assertTrue(policy.local_scope(policy.SCOPE, url))
        for url in (
            "https://potapoff.example:443",
            "https://localhost.evil:28443",
            "https://localhost:28443/api",
            "https://localhost:28443?q=x",
            "https://u@localhost:28443",
            "https://localhost",
        ):
            self.assertFalse(policy.local_scope(policy.SCOPE, url))
        self.assertFalse(policy.local_scope("", "https://localhost:28443"))

    def test_hash_exact_current_test_format(self):
        self.assertTrue(
            policy.valid_hash("$bcrypt-sha256$v=2,t=2b,r=12$" + "A" * 22 + "$" + "B" * 31)
        )
        self.assertTrue(policy.valid_hash("$2b$12$" + "C" * 53))
        for h in (
            "plaintext",
            "$2b$04$" + "A" * 53,
            "$2b$15$" + "A" * 53,
            "$bcrypt-sha256$v=2,t=2b,r=12$" + "A" * 21 + "$" + "B" * 31,
        ):
            self.assertFalse(policy.valid_hash(h))

    def test_identity_proof_and_entitlement(self):
        now = datetime.now(UTC)
        self.assertTrue(policy.fresh_proof(int(now.timestamp()), now))
        self.assertFalse(policy.fresh_proof(int(now.timestamp()) - 121, now))
        self.assertFalse(policy.fresh_proof(int(now.timestamp()) + 6, now))
        self.assertTrue(policy.valid_entitlement(now + timedelta(days=7), now))
        self.assertFalse(policy.valid_entitlement(now - timedelta(seconds=1), now))
        self.assertFalse(policy.valid_entitlement(now + timedelta(days=31), now))
        self.assertTrue(policy.valid_login("fixture_01"))
        self.assertFalse(policy.valid_login("test@example.com"))
        self.assertTrue(policy.valid_telegram_id("123456789"))
        self.assertFalse(policy.valid_telegram_id("0"))
        self.assertEqual(policy.canonical_uuid(UID), UID)
        with self.assertRaises(ValueError):
            policy.canonical_uuid(UID.upper())

    def test_pg_guard_tombstone_and_lock_contract(self):
        pg = constants["PG_FUNCTION"]
        self.assertIn("pg_advisory_xact_lock", pg)
        self.assertIn("test_deleted_identities", pg)
        self.assertIn("sha256(convert_to(NEW.id::text", pg)
        self.assertIn("test_account_deletion_ops", pg)
        self.assertIn("test_credential_syncs", pg)
        self.assertEqual(
            policy.lock_keys(UID, "FiXture", "123"),
            sorted(["uid:" + UID, "login:fixture", "tg:123"]),
        )


class SQLiteGate(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        db_init(self.db)
        self.db.execute("INSERT INTO users VALUES(?,?,?,?)", (UID, "fixture", None, 0))
        self.db.execute(
            "INSERT INTO test_credential_syncs VALUES(?,?,?,?,?,?)",
            ("req", UID, "123", "fixture", "grant", "hash"),
        )
        self.db.execute("INSERT INTO users VALUES(?,?,?,?)", (OTHER, "other", None, 1))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def denied(self, sql, args):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(sql, args)

    def test_ledger_reserves_login_tgid_and_no_link(self):
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (NEW, "FIXTURE", None, 1))
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (NEW, "fresh", "123", 1))
        self.denied("UPDATE users SET telegram_id=? WHERE id=?", ("123", OTHER))
        self.denied("UPDATE users SET telegram_id=? WHERE id=?", ("123", UID))
        self.denied("UPDATE users SET email=? WHERE id=?", ("different", UID))
        self.db.execute("UPDATE users SET is_active=1 WHERE id=?", (UID,))

    def test_pending_gate_denies_restore_rebind_until_both_complete(self):
        self.db.execute(
            "INSERT INTO test_account_deletion_ops VALUES(?,?,?,?,?)",
            ("op", UID, "123", "fixture", "authorized"),
        )
        self.denied("UPDATE users SET is_active=1 WHERE id=?", (UID,))
        self.denied("UPDATE users SET email=? WHERE id=?", ("different", UID))
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (NEW, "fixture", None, 1))
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (NEW, "fresh", "123", 1))
        self.db.execute("UPDATE users SET email=? WHERE id=?", ("other2", OTHER))
        self.db.execute("DELETE FROM test_credential_syncs WHERE user_id=?", (UID,))
        self.db.execute("DELETE FROM users WHERE id=?", (UID,))
        self.db.execute(
            "UPDATE test_account_deletion_ops SET state='core_deleted' WHERE operation_id='op'"
        )
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (UID, "different", None, 1))
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (NEW, "fixture", None, 1))
        self.denied("INSERT INTO users VALUES(?,?,?,?)", (NEW, "fresh", "123", 1))
        self.db.execute(
            "INSERT INTO test_deleted_identities VALUES(?,?,?,?)",
            (policy.digest(UID), "r", "g", "h"),
        )
        self.db.execute(
            "UPDATE test_account_deletion_ops SET state='completed',user_id=NULL,"
            "telegram_id=NULL,login_key=NULL WHERE operation_id='op'"
        )
        self.db.execute("INSERT INTO users VALUES(?,?,?,?)", (NEW, "fresh", None, 1))
        self.db.execute(
            "INSERT INTO test_credential_syncs VALUES(?,?,?,?,?,?)",
            ("req2", NEW, "123", "fresh", "grant2", "hash2"),
        )
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM users").fetchone()[0], 2)
        self.assertEqual(
            self.db.execute(
                "SELECT COUNT(*) FROM test_deleted_identities WHERE uuid_digest=?",
                (policy.digest(UID),),
            ).fetchone()[0],
            1,
        )

    def test_pending_identity_blocks_only_matching_order_writes(self):
        self.db.execute(
            "INSERT INTO test_account_deletion_ops VALUES(?,?,?,?,?)",
            ("op", NEW, "555", "legacy", "authorized"),
        )
        self.denied("INSERT INTO subscription_orders VALUES(?,?,?)", ("one", "LEGACY", 999))
        self.denied("INSERT INTO subscription_orders VALUES(?,?,?)", ("two", "fresh", 555))
        self.db.execute("INSERT INTO subscription_orders VALUES(?,?,?)", ("other", "fresh", 999))
        self.denied(
            "UPDATE subscription_orders SET telegram_user_id=? WHERE payload=?", (555, "other")
        )
        self.db.execute(
            "UPDATE test_account_deletion_ops SET state='completed' WHERE operation_id='op'"
        )
        self.db.execute("INSERT INTO subscription_orders VALUES(?,?,?)", ("one", "legacy", 555))
        self.assertEqual(
            self.db.execute("SELECT count(*) FROM subscription_orders").fetchone()[0], 2
        )

    def test_sqlite_concurrent_writers_one_ledger(self):
        with tempfile.TemporaryDirectory() as t:
            path = pathlib.Path(t) / "fixture.db"
            with sqlite3.connect(path) as d:
                db_init(d)
            barrier = threading.Barrier(2)
            results = []

            def run(uid):
                with sqlite3.connect(path, timeout=5) as d:
                    barrier.wait()
                    try:
                        d.execute("BEGIN IMMEDIATE")
                        d.execute("INSERT INTO users VALUES(?,?,?,?)", (uid, "fresh", None, 1))
                        d.execute(
                            "INSERT INTO test_credential_syncs VALUES(?,?,?,?,?,?)",
                            (uid, uid, "123", "fresh", uid, "hash"),
                        )
                        d.commit()
                        results.append("committed")
                    except sqlite3.IntegrityError:
                        d.rollback()
                        results.append("denied")

            workers = [threading.Thread(target=run, args=(i,)) for i in (UID, NEW)]
            for w in workers:
                w.start()
            for w in workers:
                w.join()
            self.assertEqual(sorted(results), ["committed", "denied"])
            with sqlite3.connect(path) as d:
                self.assertEqual(d.execute("SELECT count(*) FROM users").fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
