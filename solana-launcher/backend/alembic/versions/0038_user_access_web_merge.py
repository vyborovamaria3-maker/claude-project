"""Merge the independent web-subscription and reversible account-access branches."""

revision = "0038_user_access_web_merge"
down_revision = ("0036_web_subscription_claims", "0037_user_auth_generation")
branch_labels = None
depends_on = None


def upgrade() -> None:
    """The two parent revisions own their distinct schema changes."""


def downgrade() -> None:
    """The two parent revisions own their independent downgrade guards."""
