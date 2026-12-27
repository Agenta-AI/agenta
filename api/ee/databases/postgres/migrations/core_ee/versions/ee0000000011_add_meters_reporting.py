"""add meters.reporting

The `value` that the usage event in flight reports up to, or NULL when none is in
flight. Nullable with no default, so Postgres does not rewrite the table.

Revision ID: ee0000000011
Revises: ee0000000010
Create Date: 2026-12-27 00:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "ee0000000011"
down_revision: Union[str, None] = "ee0000000010"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("meters", sa.Column("reporting", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("meters", "reporting")
