"""add the composio_project secret kind

An organization's Composio project key is stored as a `secrets` row of kind
`COMPOSIO_PROJECT`, owned by the organization with no project, user or slug.

Revision ID: oss000000078
Revises: oss000000077
"""

from typing import Sequence, Union

from alembic import op
from sqlalchemy import text

revision: str = "oss000000078"
down_revision: Union[str, None] = "oss000000077"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(
            "ALTER TYPE secretkind_enum ADD VALUE IF NOT EXISTS 'COMPOSIO_PROJECT'"
        )


def downgrade() -> None:
    # Postgres cannot drop an enum value. Refuse downgrade while rows of this kind
    # exist, because they hold the only copy of the organization project keys.
    has_rows = (
        op.get_bind()
        .execute(
            text("SELECT 1 FROM secrets WHERE kind::text = 'COMPOSIO_PROJECT' LIMIT 1")
        )
        .first()
        is not None
    )
    if has_rows:
        raise RuntimeError(
            "Cannot downgrade oss000000078 while COMPOSIO_PROJECT secrets exist; "
            "those rows hold the only copy of the organization project keys."
        )
