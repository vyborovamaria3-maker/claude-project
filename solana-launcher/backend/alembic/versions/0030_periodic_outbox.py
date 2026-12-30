"""Add durable periodic dispatch and atomic completion records."""

import sqlalchemy as sa
from alembic import op

revision = "0030_periodic_outbox"
down_revision = "0029_tg_dataset_ckpt"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "periodic_runs",
        sa.Column("key", sa.String(200), primary_key=True),
        sa.Column("task_name", sa.String(100), nullable=False),
        sa.Column("scheduled_for", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("dispatches", sa.Integer(), nullable=False),
        sa.Column("last_dispatched_at", sa.DateTime(timezone=True)),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("result", sa.JSON()),
        sa.CheckConstraint("status IN ('pending', 'done', 'blocked')", name="ck_periodic_status"),
        sa.CheckConstraint("dispatches >= 0", name="ck_periodic_dispatches"),
    )
    op.create_index("ix_periodic_task_status", "periodic_runs", ["task_name", "status"])
    op.create_table(
        "periodic_heartbeat",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("tick_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_periodic_heartbeat_singleton"),
    )


def downgrade() -> None:
    op.drop_table("periodic_heartbeat")
    op.drop_index("ix_periodic_task_status", table_name="periodic_runs")
    op.drop_table("periodic_runs")
