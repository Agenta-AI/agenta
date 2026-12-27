"""add secrets data key id index

Validates `fk_secrets_data_key_id` and builds `ix_secrets_data_key_id` concurrently, so
reads and writes of `secrets` go on. Both read the whole table. Its own revision, as
`oss000000072`: `CREATE INDEX CONCURRENTLY` cannot run in a transaction. A retry drops a
leftover invalid index first.

Revision ID: oss000000076
Revises: oss000000075
Create Date: 2026-12-27 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op

revision: str = "oss000000076"
down_revision: Union[str, None] = "oss000000075"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TABLE secrets VALIDATE CONSTRAINT fk_secrets_data_key_id")
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS ix_secrets_data_key_id")
        op.execute(
            "CREATE INDEX CONCURRENTLY ix_secrets_data_key_id ON secrets (data_key_id) "
            "WHERE data_key_id IS NOT NULL"
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS ix_secrets_data_key_id")
