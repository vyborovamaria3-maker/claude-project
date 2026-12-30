"""Merge local TEST accounts and optional web subscription branch."""

revision = "0040_test_local_accounts_merge"
down_revision = ("0038_user_access_web_merge", "0039_test_local_accounts")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
