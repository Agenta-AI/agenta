"""Add the calling turn's effective parameters for child update replay.

`parameters` holds the redacted, capped effective config the turn ran under, stamped
only by the verified runner. Child update turns read it to keep the parent's runtime
config and warm sandbox. It is nullable with no default, so the column is added without
a table rewrite.
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "oss000000075"
down_revision = "oss000000074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "session_turns",
        sa.Column(
            "parameters",
            postgresql.JSONB(none_as_null=True),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("session_turns", "parameters")
