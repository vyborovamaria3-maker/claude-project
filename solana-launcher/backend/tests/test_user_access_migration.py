"""Exercise additive generation migration against disposable SQLite."""
import importlib.util
import os
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def migration():
    path = (
        Path(__file__).resolve().parents[1]
        / "alembic" / "versions" / "0037_user_auth_generation.py"
    )
    spec = importlib.util.spec_from_file_location("user_generation_migration", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("dialect", ["sqlite", "postgres"])
def test_additive_default_and_guarded_downgrade(dialect):
    module = migration()
    assert module.down_revision == "0035_subscription_order_audit"
    if dialect == "postgres":
        if os.getenv("POTAPOFF_ACCESS_TEST_POSTGRES") != "1":
            pytest.skip("isolated PostgreSQL fixture not enabled")
        engine = sa.create_engine(
            "postgresql+psycopg://fixture:fixture@127.0.0.1:5432/fixture"
        )
    else:
        engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        if dialect == "postgres":
            schema = "access_fixture_" + uuid4().hex
            conn.execute(sa.text(f'CREATE SCHEMA "{schema}"'))
            conn.execute(sa.text(f'SET LOCAL search_path TO "{schema}"'))
        conn.execute(sa.text(
            "CREATE TABLE users (id TEXT PRIMARY KEY, is_active BOOLEAN NOT NULL)"
        ))
        conn.execute(sa.text("INSERT INTO users VALUES ('fixture', true)"))
        context = MigrationContext.configure(conn)
        with Operations.context(context):
            module.upgrade()
            assert conn.execute(sa.text(
                "SELECT id, is_active, auth_generation FROM users"
            )).one() == ("fixture", 1, 0)
            conn.execute(sa.text("INSERT INTO users (id, is_active) VALUES ('new', true)"))
            assert conn.execute(sa.text(
                "SELECT auth_generation FROM users WHERE id='new'"
            )).scalar_one() == 0
            conn.execute(sa.text("UPDATE users SET auth_generation=1 WHERE id='fixture'"))
            with pytest.raises(RuntimeError, match="revocations"):
                module.downgrade()
            assert conn.execute(sa.text(
                "SELECT auth_generation FROM users WHERE id='fixture'"
            )).scalar_one() == 1
            conn.execute(sa.text("UPDATE users SET auth_generation=0"))
            module.downgrade()
            assert conn.execute(sa.text(
                "SELECT id FROM users ORDER BY id"
            )).scalars().all() == ["fixture", "new"]
        if dialect == "postgres":
            conn.execute(sa.text(f'DROP SCHEMA "{schema}" CASCADE'))
    engine.dispose()
