"""add api keys service account index

`ix_api_keys_service_account_id`, built concurrently, so writes to `api_keys` go on.
Its own revision: `CREATE INDEX CONCURRENTLY` cannot run in a transaction, and an
interrupted build must not leave `oss000000071` half done. A retry drops a leftover
invalid index first.

Revision ID: oss000000072
Revises: oss000000071
Create Date: 2026-12-01 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op

revision: str = "oss000000072"
down_revision: Union[str, None] = "oss000000071"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS ix_api_keys_service_account_id")
        op.execute(
            "CREATE INDEX CONCURRENTLY ix_api_keys_service_account_id "
            "ON api_keys (service_account_id)"
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS ix_api_keys_service_account_id")
