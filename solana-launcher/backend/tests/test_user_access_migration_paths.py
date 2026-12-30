"""Verify the independent Alembic branches on disposable PostgreSQL only."""

import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.config import Config
from alembic.script import ScriptDirectory

BASE = "0035_subscription_order_audit"
WEB = "0036_web_subscription_claims"
ACCESS = "0037_user_auth_generation"
MERGE = "0038_user_access_web_merge"
LOCAL = "0039_test_local_accounts"
FINAL = "0040_test_local_accounts_merge"
LOCAL_TABLES = {"test_credential_syncs", "test_account_deletion_ops", "test_deleted_identities"}
ROOT = Path(__file__).resolve().parents[1]
FIXTURE_DSN = "postgresql+psycopg://fixture:fixture@127.0.0.1:5432/fixture"


def test_single_merge_head_and_distinct_parent_paths():
    cfg = Config(str(ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(ROOT / "alembic"))
    scripts = ScriptDirectory.from_config(cfg)
    assert scripts.get_heads() == [FINAL]
    assert scripts.get_revision(LOCAL).down_revision == ACCESS
    assert set(scripts.get_revision(FINAL).down_revision) == {MERGE, LOCAL}
    assert [r.revision for r in scripts.iterate_revisions(LOCAL, ACCESS)] == [LOCAL]
    assert scripts.get_revision(ACCESS).down_revision == BASE
    assert scripts.get_revision(WEB).down_revision == BASE
    assert set(scripts.get_revision(MERGE).down_revision) == {ACCESS, WEB}
    assert [r.revision for r in scripts.iterate_revisions(ACCESS, BASE)] == [ACCESS]
    assert [r.revision for r in scripts.iterate_revisions(WEB, BASE)] == [WEB]


def run_alembic(dsn, *args, expected=True):
    # The caller provides only disposable fixture URLs generated below.
    env = {
        "PATH": os.environ.get("PATH", ""),
        "ENVIRONMENT": "test",
        "SECRET_KEY": "migration-fixture-unique-key-" + "7" * 36,
        "DATABASE_URL": dsn,
    }
    result = subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if expected:
        assert result.returncode == 0, result.stderr[-4000:]
    else:
        assert result.returncode != 0
        assert "Account revocations exist" in result.stderr


@pytest.mark.parametrize("entry", [BASE, WEB, ACCESS, LOCAL])
def test_actual_postgres_upgrade_paths(entry):
    if os.getenv("POTAPOFF_ACCESS_TEST_POSTGRES") != "1":
        pytest.skip("isolated PostgreSQL fixture not enabled")
    # Fixed loopback CI database/role. No developer or production DSN accepted.
    db = "access_graph_" + uuid4().hex
    management = sa.create_engine(FIXTURE_DSN, isolation_level="AUTOCOMMIT")
    engine = None
    created = False
    try:
        with management.connect() as conn:
            conn.execute(sa.text(f'CREATE DATABASE "{db}"'))
            created = True
        dsn = f"postgresql+asyncpg://fixture:fixture@127.0.0.1:5432/{db}"
        engine = sa.create_engine(FIXTURE_DSN.rsplit("/", 1)[0] + "/" + db)

        def alembic(*args, expected=True):
            run_alembic(dsn, *args, expected=expected)

        def state():
            with engine.connect() as conn:
                revision = (
                    conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalars().all()
                )
                inspector = sa.inspect(conn)
                users = inspector.get_columns("users")
                generation = next((c for c in users if c["name"] == "auth_generation"), None)
                tables = set(inspector.get_table_names())
                row = conn.execute(
                    sa.text(
                        "SELECT id, is_active, subscription_expires_at FROM users WHERE id=:uid"
                    ),
                    {"uid": uid},
                ).one()
                order = conn.execute(
                    sa.text(
                        "SELECT status,payment_signature,total_amount FROM subscription_orders "
                        "WHERE payload='fixture-order'"
                    )
                ).one()
                evidence = conn.execute(
                    sa.text(
                        "SELECT count(*) FROM subscription_payment_evidence "
                        "WHERE order_payload='fixture-order'"
                    )
                ).scalar_one()
                audit_count = conn.execute(
                    sa.text(
                        "SELECT count(*) FROM subscription_order_audit_events "
                        "WHERE order_payload='fixture-order'"
                    )
                ).scalar_one()
                claim = None
                if "subscription_payment_claims" in tables:
                    claim = conn.execute(
                        sa.text(
                            "SELECT channel,order_id FROM subscription_payment_claims "
                            "WHERE signature='fixture-signature'"
                        )
                    ).one()
                current_gen = None
                if generation is not None:
                    assert isinstance(generation["type"], sa.BigInteger)
                    assert generation["nullable"] is False
                    assert generation["default"] is not None and "0" in str(generation["default"])
                    current_gen = conn.execute(
                        sa.text("SELECT auth_generation FROM users WHERE id=:uid"), {"uid": uid}
                    ).scalar_one()
                return {
                    "revision": revision,
                    "tables": tables,
                    "gen": current_gen,
                    "user": row,
                    "order": order,
                    "evidence": evidence,
                    "audit": audit_count,
                    "claim": claim,
                }

        uid = uuid4()
        alembic("upgrade", BASE)
        with engine.begin() as conn:
            conn.execute(
                sa.text(
                    "INSERT INTO users (id,email,is_active,is_superuser,created_at,updated_at,"
                    "subscription_expires_at) VALUES (:uid,'fixture@example.com',true,false,"
                    "now(),now(),now()+interval '7 days')"
                ),
                {"uid": uid},
            )
            conn.execute(
                sa.text(
                    "INSERT INTO subscription_orders "
                    "(payload,telegram_user_id,login,currency,total_amount,access_days,status,"
                    "payment_signature,created_at,expires_at,updated_at,paid_at) VALUES "
                    "('fixture-order',90000001,'fixture','SOL',100,30,'paid',"
                    "'fixture-signature',now(),now(),now(),now())"
                )
            )
            conn.execute(
                sa.text(
                    "INSERT INTO subscription_payment_evidence "
                    "(order_payload,payment_signature,observed_at) "
                    "VALUES ('fixture-order','fixture-signature',now())"
                )
            )
            conn.execute(
                sa.text(
                    "INSERT INTO subscription_order_audit_events "
                    "(order_payload,event_type,actor) VALUES ('fixture-order','fixture','fixture')"
                )
            )
        before = state()
        assert before["revision"] == [BASE] and before["gen"] is None
        assert before["evidence"] == before["audit"] == 1
        assert "web_subscription_orders" not in before["tables"]
        assert "subscription_payment_claims" not in before["tables"]

        def preserved(after):
            for field in ("user", "order", "evidence", "audit"):
                assert after[field] == before[field], field

        if entry == WEB:
            alembic("upgrade", WEB)
            step = state()
            preserved(step)
            assert step["revision"] == [WEB] and step["gen"] is None
            assert step["claim"] == ("telegram", "fixture-order")
        elif entry == ACCESS:
            alembic("upgrade", ACCESS)
            step = state()
            preserved(step)
            assert step["revision"] == [ACCESS] and step["gen"] == 0
            assert step["tables"] == before["tables"]  # no web/payment schema writes
            alembic("downgrade", BASE)
            restored = state()
            preserved(restored)
            assert restored["revision"] == [BASE] and restored["gen"] is None
            alembic("upgrade", ACCESS)
            with engine.begin() as conn:
                conn.execute(sa.text("UPDATE users SET auth_generation=1"))
            # Once used, the real downgrade guard must prevent token resurrection.
            alembic("downgrade", BASE, expected=False)
            guarded = state()
            preserved(guarded)
            assert guarded["revision"] == [ACCESS] and guarded["gen"] == 1

        elif entry == LOCAL:
            alembic("upgrade", ACCESS)
            alembic("upgrade", LOCAL)
            step = state()
            preserved(step)
            assert step["revision"] == [LOCAL] and step["gen"] == 0
            assert step["tables"] == before["tables"] | LOCAL_TABLES
            assert step["claim"] is None
            alembic("downgrade", ACCESS)
            assert state()["tables"] == before["tables"]
            alembic("upgrade", LOCAL)

        alembic("upgrade", "heads")
        final = state()
        preserved(final)
        assert final["revision"] == [FINAL]
        assert LOCAL_TABLES <= final["tables"]
        assert final["gen"] == (1 if entry == ACCESS else 0)
        assert final["claim"] == ("telegram", "fixture-order")
        assert "web_subscription_orders" in final["tables"]
        # Re-running the full upgrade must be idempotent.
        alembic("upgrade", "heads")
        assert state() == final
    finally:
        if engine is not None:
            engine.dispose()
        if created:
            with management.connect() as conn:
                conn.execute(sa.text(f'DROP DATABASE "{db}"'))
        management.dispose()


@pytest.mark.parametrize("entry", [BASE, WEB, ACCESS, LOCAL])
def test_sqlite_branch_from_disposable_0035_boundary(tmp_path, entry):
    # Historical migrations before 0035 contain PostgreSQL-specific ALTER syntax.
    # This fixture represents only the boundary schema needed by these revisions;
    # the complete historic migration path is tested separately on PostgreSQL.
    path = tmp_path / "synthetic-0035.sqlite"
    connect = sa.create_engine(f"sqlite:///{path}")
    dsn = f"sqlite+aiosqlite:///{path}"
    try:
        with connect.begin() as conn:
            conn.execute(
                sa.text(
                    "CREATE TABLE users (id CHAR(32) PRIMARY KEY, is_active BOOLEAN NOT NULL, "
                    "email TEXT, telegram_id TEXT)"
                )
            )
            conn.execute(
                sa.text(
                    "CREATE TABLE subscription_orders "
                    "(payload TEXT PRIMARY KEY, payment_signature TEXT UNIQUE, "
                    "login TEXT, telegram_user_id BIGINT)"
                )
            )
            conn.execute(
                sa.text(
                    "CREATE TABLE subscription_payment_evidence "
                    "(order_payload TEXT NOT NULL, payment_signature TEXT NOT NULL)"
                )
            )
            conn.execute(
                sa.text(
                    "CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY NOT NULL)"
                )
            )
            conn.execute(
                sa.text("INSERT INTO alembic_version VALUES (:version)"), {"version": BASE}
            )
            conn.execute(sa.text("INSERT INTO users (id,is_active) VALUES ('fixture-user',true)"))
            conn.execute(
                sa.text(
                    "INSERT INTO subscription_orders(payload,payment_signature) "
                    "VALUES ('fixture-order','fixture-signature')"
                )
            )
            conn.execute(
                sa.text(
                    "INSERT INTO subscription_payment_evidence "
                    "VALUES ('fixture-order','fixture-signature')"
                )
            )

        def state():
            with connect.connect() as conn:
                inspector = sa.inspect(conn)
                gen = None
                if any(c["name"] == "auth_generation" for c in inspector.get_columns("users")):
                    gen = conn.execute(sa.text("SELECT auth_generation FROM users")).scalar_one()
                tables = set(inspector.get_table_names())
                claim = None
                if "subscription_payment_claims" in tables:
                    claim = conn.execute(
                        sa.text("SELECT channel,order_id FROM subscription_payment_claims")
                    ).one()
                assert conn.execute(sa.text("SELECT id,is_active FROM users")).one() == (
                    "fixture-user",
                    1,
                )
                assert conn.execute(
                    sa.text("SELECT payload,payment_signature FROM subscription_orders")
                ).one() == ("fixture-order", "fixture-signature")
                assert (
                    conn.execute(
                        sa.text("SELECT count(*) FROM subscription_payment_evidence")
                    ).scalar_one()
                    == 1
                )
                return (
                    conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one(),
                    tables,
                    gen,
                    claim,
                )

        original = state()
        if entry == WEB:
            run_alembic(dsn, "upgrade", WEB)
            revision, tables, gen, claim = state()
            assert revision == WEB and gen is None and claim == ("telegram", "fixture-order")
            assert "web_subscription_orders" in tables
        elif entry == ACCESS:
            run_alembic(dsn, "upgrade", ACCESS)
            assert state() == (ACCESS, original[1], 0, None)
            run_alembic(dsn, "downgrade", BASE)
            assert state() == original
            run_alembic(dsn, "upgrade", ACCESS)
            with connect.begin() as conn:
                conn.execute(sa.text("UPDATE users SET auth_generation=1"))
            run_alembic(dsn, "downgrade", BASE, expected=False)
            assert state() == (ACCESS, original[1], 1, None)
        elif entry == LOCAL:
            run_alembic(dsn, "upgrade", ACCESS)
            run_alembic(dsn, "upgrade", LOCAL)
            assert state() == (LOCAL, original[1] | LOCAL_TABLES, 0, None)
            run_alembic(dsn, "downgrade", ACCESS)
            assert state() == (ACCESS, original[1], 0, None)
            run_alembic(dsn, "upgrade", LOCAL)
        run_alembic(dsn, "upgrade", "heads")
        revision, tables, gen, claim = state()
        assert revision == FINAL and claim == ("telegram", "fixture-order")
        assert LOCAL_TABLES <= tables
        assert "web_subscription_orders" in tables
        assert gen == (1 if entry == ACCESS else 0)
    finally:
        connect.dispose()
