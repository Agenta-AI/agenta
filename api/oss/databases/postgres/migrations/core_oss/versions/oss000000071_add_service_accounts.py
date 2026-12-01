"""add service accounts

The schema of service accounts (`service-identity`). A service account is a non-human
member of one project, with a name and one role. `api_keys.service_account_id` names
the account a key acts as. `api_keys.is_personal` marks a personal key; only this
release's code sets it. A key with neither is a legacy key: it acts as its creator, as
before. So a key that an old pod creates during the rollout stays a legacy key, never a
personal one.

1. Table `service_accounts`: primary key `(project_id, id)`, unique `id`, foreign key to
   `projects` with cascade. New, so nothing else is locked.
2. Nullable `api_keys.service_account_id`, and a foreign key
   `(project_id, service_account_id)` to `service_accounts (project_id, id)` with cascade.
   The constraint is added `NOT VALID` and validated in a second statement, so the
   short lock of the add does not wait on a scan. Every row is NULL, so the validation
   reads the table once and checks nothing.
3. `api_keys.is_personal`, NOT NULL with server default false: every existing key is a
   legacy key until `oss000000073` converts it. A constant default changes no row.

One transaction, so an interrupted run leaves nothing behind and a retry starts over.
Old code ignores the columns and the table. `oss000000072` builds the index
concurrently; `oss000000073` converts the existing keys.

Revision ID: oss000000071
Revises: oss000000070
Create Date: 2026-12-01 00:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "oss000000071"
down_revision: Union[str, None] = "oss000000070"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "service_accounts",
        sa.Column("project_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.String(), nullable=True),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=True,
        ),
        sa.Column("updated_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("created_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("deleted_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.PrimaryKeyConstraint("project_id", "id", name="pk_service_accounts"),
        sa.UniqueConstraint("id", name="uq_service_accounts_id"),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name="fk_service_accounts_project_id_projects",
            ondelete="CASCADE",
        ),
    )

    # Bound the wait for the lock old pods may hold on `api_keys`, as `oss000000070`.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS service_account_id UUID")
    op.execute(
        "ALTER TABLE api_keys "
        "ADD CONSTRAINT fk_api_keys_service_account "
        "FOREIGN KEY (project_id, service_account_id) "
        "REFERENCES service_accounts (project_id, id) ON DELETE CASCADE NOT VALID"
    )
    op.execute("ALTER TABLE api_keys VALIDATE CONSTRAINT fk_api_keys_service_account")
    op.execute(
        "ALTER TABLE api_keys "
        "ADD COLUMN IF NOT EXISTS is_personal BOOLEAN NOT NULL DEFAULT false"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE api_keys DROP COLUMN IF EXISTS is_personal")
    op.execute(
        "ALTER TABLE api_keys DROP CONSTRAINT IF EXISTS fk_api_keys_service_account"
    )
    op.execute("ALTER TABLE api_keys DROP COLUMN IF EXISTS service_account_id")
    op.drop_table("service_accounts")
