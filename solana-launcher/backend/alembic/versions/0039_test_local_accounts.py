"""Local TEST credential ledger and durable pending account deletion gate.

Branch from 0037 permits explicit local installation without payment migrations.
Default-disabled routes require exact loopback scope and purpose-specific keys.
"""

import sqlalchemy as sa
from alembic import op

revision = "0039_test_local_accounts"
down_revision = "0037_user_auth_generation"
branch_labels = None
depends_on = None

PG_FUNCTION = """
CREATE FUNCTION guard_test_local_account_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE k text;
BEGIN
  IF TG_OP='UPDATE' AND NEW.email IS NOT DISTINCT FROM OLD.email
     AND NEW.telegram_id IS NOT DISTINCT FROM OLD.telegram_id
     AND NEW.is_active IS NOT DISTINCT FROM OLD.is_active THEN RETURN NEW; END IF;
  FOR k IN SELECT DISTINCT x FROM unnest(ARRAY[
      'uid:' || NEW.id::text, 'login:' || lower(NEW.email), 'tg:' || NEW.telegram_id
    ]) AS t(x) WHERE x IS NOT NULL ORDER BY x
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('potapoff-test-account:' || k,0));
  END LOOP;
  IF EXISTS(SELECT 1 FROM test_deleted_identities d
      WHERE d.uuid_digest=encode(sha256(convert_to(NEW.id::text,'UTF8')),'hex'))
  THEN RAISE EXCEPTION 'Deleted TEST identity cannot be reused' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM test_account_deletion_ops p WHERE p.state <> 'completed'
      AND (p.user_id=NEW.id OR p.login_key=lower(NEW.email) OR p.telegram_id=NEW.telegram_id))
  THEN RAISE EXCEPTION 'TEST account deletion pending' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM test_credential_syncs s WHERE
      (s.user_id<>NEW.id AND (s.login_key=lower(NEW.email) OR s.telegram_id=NEW.telegram_id))
      OR (s.user_id=NEW.id AND (s.login_key IS DISTINCT FROM lower(NEW.email)
          OR NEW.telegram_id IS NOT NULL)))
  THEN RAISE EXCEPTION 'TEST account identity reserved' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
"""
PG_TRIGGER = """
CREATE TRIGGER tr_test_local_account_identity
BEFORE INSERT OR UPDATE OF email,telegram_id,is_active ON users
FOR EACH ROW EXECUTE FUNCTION guard_test_local_account_identity();
"""
PG_ORDER_FUNCTION = """
CREATE FUNCTION guard_test_pending_subscription_order() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM test_account_deletion_ops p WHERE p.state <> 'completed'
      AND (p.login_key=lower(NEW.login) OR p.telegram_id=NEW.telegram_user_id::text))
  THEN RAISE EXCEPTION 'TEST account deletion pending' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
"""
PG_ORDER_TRIGGER = """
CREATE TRIGGER tr_test_pending_subscription_order
BEFORE INSERT OR UPDATE OF login,telegram_user_id ON subscription_orders
FOR EACH ROW EXECUTE FUNCTION guard_test_pending_subscription_order();
"""
SQLITE_ORDER_BODY = """
 SELECT CASE WHEN EXISTS(SELECT 1 FROM test_account_deletion_ops p WHERE p.state <> 'completed'
      AND (p.login_key=lower(NEW.login) OR p.telegram_id=CAST(NEW.telegram_user_id AS TEXT)))
 THEN RAISE(ABORT,'TEST account deletion pending') END;
"""
SQLITE_ORDER_INSERT = (
    "CREATE TRIGGER tr_test_pending_subscription_order_insert BEFORE INSERT ON subscription_orders "
    "BEGIN " + SQLITE_ORDER_BODY + " END;"
)
SQLITE_ORDER_UPDATE = (
    "CREATE TRIGGER tr_test_pending_subscription_order_update BEFORE UPDATE OF "
    "login,telegram_user_id ON subscription_orders BEGIN " + SQLITE_ORDER_BODY + " END;"
)
SQLITE_BODY = """
 SELECT CASE WHEN EXISTS(SELECT 1 FROM test_account_deletion_ops p WHERE p.state <> 'completed'
      AND (p.user_id=NEW.id OR p.login_key=lower(NEW.email) OR p.telegram_id=NEW.telegram_id))
 THEN RAISE(ABORT,'TEST account deletion pending') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM test_credential_syncs s WHERE
      (s.user_id<>NEW.id AND (s.login_key=lower(NEW.email) OR s.telegram_id=NEW.telegram_id))
      OR (s.user_id=NEW.id AND (s.login_key IS NOT lower(NEW.email)
          OR NEW.telegram_id IS NOT NULL)))
 THEN RAISE(ABORT,'TEST account identity reserved') END;
"""
SQLITE_INSERT = (
    "CREATE TRIGGER tr_test_local_account_insert BEFORE INSERT ON users BEGIN "
    + SQLITE_BODY
    + " END;"
)
SQLITE_UPDATE = (
    "CREATE TRIGGER tr_test_local_account_update BEFORE UPDATE OF "
    "email,telegram_id,is_active ON users "
    "WHEN NEW.email IS NOT OLD.email OR NEW.telegram_id IS NOT OLD.telegram_id "
    "OR NEW.is_active IS NOT OLD.is_active "
    "BEGIN " + SQLITE_BODY + " END;"
)


def upgrade() -> None:
    op.create_table(
        "test_credential_syncs",
        sa.Column("request_id", sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column(
            "user_id",
            sa.Uuid(as_uuid=False),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
            unique=True,
        ),
        sa.Column("telegram_id", sa.String(32), nullable=False, unique=True),
        sa.Column("login_key", sa.String(32), nullable=False, unique=True),
        sa.Column("demo_grant_id", sa.String(64), nullable=False, unique=True),
        sa.Column("credential_digest", sa.String(64), nullable=False),
        sa.Column("entitlement_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "test_deleted_identities",
        sa.Column("uuid_digest", sa.String(64), primary_key=True),
        sa.Column("request_digest", sa.String(64), unique=True),
        sa.Column("grant_digest", sa.String(64), unique=True),
        sa.Column("credential_digest", sa.String(64)),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "test_account_deletion_ops",
        sa.Column("operation_id", sa.Uuid(as_uuid=False), primary_key=True),
        sa.Column("user_id", sa.Uuid(as_uuid=False)),
        sa.Column("telegram_id", sa.String(32)),
        sa.Column("login_key", sa.String(32)),
        sa.Column("binding_digest", sa.String(64), nullable=False),
        sa.Column("legacy_grant_digest", sa.String(64)),
        sa.Column("revoked_generation", sa.BigInteger(), nullable=False),
        sa.Column("state", sa.String(24), nullable=False),
        sa.Column("operator", sa.String(255), nullable=False),
        sa.Column("authorized_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("prepare_receipt_id", sa.Uuid(as_uuid=False), unique=True),
        sa.Column("prepared_at", sa.DateTime(timezone=True)),
        sa.Column("core_deleted_at", sa.DateTime(timezone=True)),
        sa.Column("deleted_auth_count", sa.Integer()),
        sa.Column("test_deleted_receipt_id", sa.Uuid(as_uuid=False), unique=True),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "state IN ('authorized','prepared','core_deleted','completed')",
            name="ck_test_deletion_state",
        ),
        sa.CheckConstraint(
            "(revoked_generation = 0 AND legacy_grant_digest IS NOT NULL) OR "
            "(revoked_generation > 0 AND legacy_grant_digest IS NULL)",
            name="ck_test_deletion_legacy_mode",
        ),
    )
    for name, column in (
        ("ux_test_deletion_pending_user", "user_id"),
        ("ux_test_deletion_pending_login", "login_key"),
        ("ux_test_deletion_pending_tgid", "telegram_id"),
    ):
        op.create_index(
            name,
            "test_account_deletion_ops",
            [column],
            unique=True,
            postgresql_where=sa.text("state <> 'completed'"),
            sqlite_where=sa.text("state <> 'completed'"),
        )
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
        op.execute(PG_FUNCTION)
        op.execute(PG_TRIGGER)
        op.execute(PG_ORDER_FUNCTION)
        op.execute(PG_ORDER_TRIGGER)
    elif dialect == "sqlite":
        op.execute(SQLITE_INSERT)
        op.execute(SQLITE_UPDATE)
        op.execute(SQLITE_ORDER_INSERT)
        op.execute(SQLITE_ORDER_UPDATE)
    else:
        raise RuntimeError("Unsupported database for TEST identity gate")


def downgrade() -> None:
    conn = op.get_bind()
    if (
        conn.execute(sa.text("SELECT 1 FROM test_deleted_identities LIMIT 1")).first()
        or conn.execute(sa.text("SELECT 1 FROM test_credential_syncs LIMIT 1")).first()
        or conn.execute(sa.text("SELECT 1 FROM test_account_deletion_ops LIMIT 1")).first()
    ):
        raise RuntimeError("TEST credential/deletion history exists; downgrade forbidden")
    if conn.dialect.name == "postgresql":
        op.execute("DROP TRIGGER tr_test_pending_subscription_order ON subscription_orders")
        op.execute("DROP FUNCTION guard_test_pending_subscription_order()")
        op.execute("DROP TRIGGER tr_test_local_account_identity ON users")
        op.execute("DROP FUNCTION guard_test_local_account_identity()")
    elif conn.dialect.name == "sqlite":
        op.execute("DROP TRIGGER tr_test_pending_subscription_order_insert")
        op.execute("DROP TRIGGER tr_test_pending_subscription_order_update")
        op.execute("DROP TRIGGER tr_test_local_account_insert")
        op.execute("DROP TRIGGER tr_test_local_account_update")
    else:
        raise RuntimeError("Unsupported database for TEST identity gate")
    op.drop_table("test_account_deletion_ops")
    op.drop_table("test_deleted_identities")
    op.drop_table("test_credential_syncs")
