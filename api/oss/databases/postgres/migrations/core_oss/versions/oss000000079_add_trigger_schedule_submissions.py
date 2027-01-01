"""add trigger schedule submissions

Table `trigger_schedule_submissions`: one row per recurring schedule event that waits for
the queue to accept it. New, and old code ignores it.

Revision ID: oss000000079
Revises: oss000000078
Create Date: 2027-01-01 00:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "oss000000079"
down_revision: Union[str, None] = "oss000000078"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # The foreign keys lock the parent tables, so bound the wait for old pods.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "trigger_schedule_submissions",
        sa.Column("project_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("event_id", sa.String(), nullable=False),
        sa.Column("event", postgresql.JSONB(), nullable=False),
        sa.Column(
            "last_attempted_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("project_id", "schedule_id", "event_id"),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "schedule_id"],
            ["trigger_schedules.project_id", "trigger_schedules.id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index(
        "ix_trigger_schedule_submissions_last_attempted_at",
        "trigger_schedule_submissions",
        ["last_attempted_at"],
    )


def downgrade() -> None:
    op.drop_table("trigger_schedule_submissions")
