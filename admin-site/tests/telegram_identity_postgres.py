"""Dedicated loopback-only PG proof query; intentionally outside unittest discovery."""
from __future__ import annotations

import contextlib
import os
from types import SimpleNamespace
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from app.telegram_identity import confirmed_telegram_handles, display_telegram_identity


def test_real_postgres_latest_signed_proof_query():
    assert os.getenv("POTAPOFF_ACCESS_TEST_POSTGRES") == "1", "dedicated fixture required"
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
            row = {
                "id": str(uid), "telegram_id": "123456789",
                "telegram_username": "NewSigned",
            }

            @contextlib.contextmanager
            def connect():
                with psycopg.connect(dsn, row_factory=dict_row) as conn:
                    yield conn

            source = SimpleNamespace(
                config=SimpleNamespace(id="potapoff", kind="postgres", role="core", schema="public"),
                connect=connect,
            )
            confirmed = confirmed_telegram_handles(source, "users", [row])
            assert confirmed == {(str(uid), "123456789"): "NewSigned"}
            assert display_telegram_identity(
                source, "users", row, confirmed
            )["telegram_username"] == "@NewSigned"
            row["telegram_username"] = "UnsignedOverride"
            assert display_telegram_identity(
                source, "users", row, confirmed
            )["telegram_username"] is None
        finally:
            management.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(db)))
