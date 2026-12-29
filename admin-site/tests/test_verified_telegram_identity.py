from __future__ import annotations

import contextlib
import os
import unittest
from types import SimpleNamespace
from uuid import uuid4

from app.services import combined_users
from app.telegram_identity import confirmed_telegram_handles, display_telegram_identity


class Source:
    def __init__(self, source_id, rows, audit_results):
        self.config = SimpleNamespace(
            id=source_id, kind="postgres" if source_id == "potapoff" else "sqlite",
            role="core" if source_id == "potapoff" else "telegram", schema="public",
            label=source_id,
        )
        self.rows = rows
        self.audit_results = audit_results
        self.queries = []

    def tables(self):
        return ["users"]

    def recent(self, table, limit):
        return self.rows[:limit]

    @contextlib.contextmanager
    def connect(self):
        yield self

    def execute(self, query, params):
        self.queries.append((query, params))
        assert "public.auth_logs" in query
        assert "meta->>'telegram_username'" in query and "SELECT *" not in query
        assert "event_type IN ('telegram_login', 'link_telegram')" in query
        assert "created_at DESC" in query
        return SimpleNamespace(fetchall=lambda: self.audit_results)


class VerifiedTelegramIdentityTest(unittest.TestCase):
    def row(self, uid, telegram_id, username, login="same-login"):
        return {
            "id": str(uid), "email": login, "telegram_id": telegram_id,
            "telegram_username": username, "is_active": True, "is_superuser": False,
            "auth_generation": 0,
        }

    def proof(self, uid, telegram_id, handle, marker="signed_init_data"):
        return {
            "user_id": uid, "telegram_id": str(telegram_id),
            "identity_source": marker, "telegram_username": handle,
        }

    def test_only_exact_uid_id_handle_proof(self):
        uid, other = uuid4(), uuid4()
        a = self.row(uid, "123456789", "RealHandle")
        b = self.row(other, "222222222", "SpoofedStore")
        source = Source("potapoff", [a, b], [
            self.proof(uid, "123456789", "RealHandle"),
            self.proof(other, "222222222", "OldSignedHandle"),  # later unsigned overwrite
            self.proof(other, "123456789", "RealHandle"),      # wrong identity
        ])
        rows = combined_users(SimpleNamespace(all=lambda: [source]))
        by_id = {row["id"]: row for row in rows}
        self.assertEqual(by_id[str(uid)]["telegram_username"], "@RealHandle")
        self.assertEqual(by_id[str(uid)]["telegram_username_state"], "verified")
        self.assertIsNone(by_id[str(other)]["telegram_username"])
        self.assertEqual(by_id[str(other)]["telegram_username_state"], "unverified")
        self.assertEqual(len(source.queries), 1)
        self.assertEqual(set(source.queries[0][1][0]), {uid, other})

    def test_missing_legacy_spoof_and_changed_handle(self):
        uid = uuid4()
        a = self.row(uid, "123456789", None)
        a["username"] = "GenericLogin"
        source = Source("potapoff", [a], [self.proof(uid, "123456789", None)])
        proof = confirmed_telegram_handles(source, "users", [a])
        self.assertEqual(display_telegram_identity(source, "users", a, proof), {
            "telegram_username": None, "telegram_username_state": "missing",
        })
        a["telegram_username"] = "NewSigned"
        source.audit_results = [self.proof(uid, "123456789", "NewSigned")]
        result = display_telegram_identity(
            source, "users", a, confirmed_telegram_handles(source, "users", [a])
        )
        self.assertEqual(result["telegram_username"], "@NewSigned")
        for marker in (None, "unverified_import", "synthetic_local_fixture"):
            source.audit_results = [self.proof(uid, "123456789", "NewSigned", marker)]
            result = display_telegram_identity(
                source, "users", a, confirmed_telegram_handles(source, "users", [a])
            )
            self.assertEqual(result, {
                "telegram_username": None, "telegram_username_state": "unverified",
            })
        source.audit_results = [self.proof(uid, "987654321", "NewSigned")]
        self.assertIsNone(display_telegram_identity(
            source, "users", a, confirmed_telegram_handles(source, "users", [a])
        )["telegram_username"])

    def test_test_projection_cannot_borrow_canonical_identity_by_login_or_uuid(self):
        uid = uuid4()
        canonical = self.row(uid, "123456789", "Real")
        external = {**canonical, "origin": "synthetic_local_fixture"}
        core = Source("potapoff", [canonical], [self.proof(uid, "123456789", "Real")])
        test = Source("telegram-test", [external], [self.proof(uid, "123456789", "Real")])
        rows = combined_users(SimpleNamespace(all=lambda: [core, test]))
        by_source = {row["source_id"]: row for row in rows}
        self.assertEqual(by_source["potapoff"]["telegram_username"], "@Real")
        self.assertEqual(by_source["telegram-test"]["telegram_username_state"], "test_fixture")
        self.assertIsNone(by_source["telegram-test"]["telegram_username"])
        self.assertIsNone(by_source["telegram-test"]["access_control"])
        self.assertEqual(test.queries, [])
        # An unknown TEST row cannot be promoted just by mimicking fields.
        external.pop("origin")
        external["telegram_identity_source"] = "signed_init_data"
        result = display_telegram_identity(test, "users", external, {
            (str(uid), "123456789"): "Real",
        })
        self.assertEqual(result["telegram_username_state"], "test_unverified")
        self.assertIsNone(result["telegram_username"])

    def test_proof_read_error_and_invalid_handle_fail_closed(self):
        uid = uuid4()
        user = self.row(uid, "123456789", "<script>")
        source = Source("potapoff", [user], [self.proof(uid, "123456789", "<script>")])
        proof = confirmed_telegram_handles(source, "users", [user])
        self.assertIsNone(display_telegram_identity(source, "users", user, proof)["telegram_username"])
        self.assertEqual(proof[(str(uid), "123456789")], None)
        user["telegram_username"] = "Real"
        source.execute = lambda *a: (_ for _ in ()).throw(RuntimeError("fixture"))
        self.assertEqual(confirmed_telegram_handles(source, "users", [user]), {})
        self.assertEqual(display_telegram_identity(source, "users", user, {}), {
            "telegram_username": None, "telegram_username_state": "unverified",
        })


    @unittest.skipUnless(
        os.getenv("POTAPOFF_ACCESS_TEST_POSTGRES") == "1", "isolated PostgreSQL fixture not enabled"
    )
    def test_real_postgres_latest_signed_proof_query(self):
        import psycopg
        from psycopg import sql
        from psycopg.rows import dict_row

        db = "telegram_proof_" + uuid4().hex
        fixture = "postgresql://fixture:fixture@127.0.0.1:5432/fixture"
        uid, other = uuid4(), uuid4()
        with psycopg.connect(fixture, autocommit=True) as management:
            management.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(db)))
            try:
                dsn = fixture.rsplit("/", 1)[0] + "/" + db
                with psycopg.connect(dsn) as conn:
                    conn.execute("""
                        CREATE TABLE public.auth_logs (
                            id uuid PRIMARY KEY, user_id uuid, telegram_id text,
                            meta json, provider text, success boolean,
                            event_type text, created_at timestamptz
                        )
                    """)
                    # An older handle, a newer signed handle, a failed newer attempt,
                    # and an unrelated identity must not be conflated.
                    for user, tid, handle, success, delta in (
                        (uid, "123456789", "OldSigned", True, 30),
                        (uid, "123456789", "NewSigned", True, 20),
                        (uid, "123456789", "FailedSpoof", False, 0),
                        (uid, "999999999", "WrongId", True, 0),
                        (other, "222222222", "OtherSigned", True, 0),
                    ):
                        conn.execute(
                            """INSERT INTO auth_logs VALUES (
                                %s,%s,%s,json_build_object(
                                    'telegram_identity_source','signed_init_data',
                                    'telegram_username',%s::text
                                ),'telegram',%s,'telegram_login',now()-make_interval(secs=>%s)
                            )""",
                            (uuid4(), user, tid, handle, success, delta),
                        )
                row = self.row(uid, "123456789", "NewSigned")
                source = Source("potapoff", [row], [])

                @contextlib.contextmanager
                def connect():
                    with psycopg.connect(dsn, row_factory=dict_row) as conn:
                        yield conn

                source.connect = connect
                confirmed = confirmed_telegram_handles(source, "users", [row])
                self.assertEqual(confirmed, {(str(uid), "123456789"): "NewSigned"})
                self.assertEqual(display_telegram_identity(
                    source, "users", row, confirmed
                )["telegram_username"], "@NewSigned")
                row["telegram_username"] = "UnsignedOverride"
                self.assertIsNone(display_telegram_identity(
                    source, "users", row, confirmed
                )["telegram_username"])
            finally:
                management.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(db)))
