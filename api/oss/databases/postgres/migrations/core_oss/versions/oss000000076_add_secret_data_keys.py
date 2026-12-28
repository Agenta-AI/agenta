"""add secret data keys

The schema of one data key per organization for the stored secrets.

1. Table `secret_data_keys`: the data key of an organization, encrypted with the master
   key. One per organization, deleted with it. New, so nothing else is locked.
2. Nullable `secrets.data_key_id`: the data key that encrypted `secrets.data`. NULL is the
   format of before, so every existing row stays readable by old and new code.
3. A foreign key between them, checked at the commit, so one transaction can replace a
   data key and encrypt the secrets again. It is added `NOT VALID`, because the validation
   reads the whole table under the lock of the new column. `oss000000077` validates it.

One transaction, so an interrupted run leaves nothing behind and a retry starts over.
Old code ignores the column and the table.

Revision ID: oss000000076
Revises: oss000000075
Create Date: 2026-12-27 00:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "oss000000076"
down_revision: Union[str, None] = "oss000000075"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Bound the wait for the locks old pods may hold, as `oss000000071`.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "secret_data_keys",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("wrapped_key", postgresql.BYTEA(), nullable=False),
        sa.Column("master_key_name", sa.String(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=True,
        ),
        sa.PrimaryKeyConstraint("id", name="pk_secret_data_keys"),
        sa.UniqueConstraint(
            "organization_id", name="uq_secret_data_keys_organization_id"
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["organizations.id"],
            name="fk_secret_data_keys_organization_id",
            ondelete="CASCADE",
        ),
    )
    op.execute("ALTER TABLE secrets ADD COLUMN IF NOT EXISTS data_key_id UUID")
    op.execute(
        "ALTER TABLE secrets "
        "ADD CONSTRAINT fk_secrets_data_key_id FOREIGN KEY (data_key_id) "
        "REFERENCES secret_data_keys (id) DEFERRABLE INITIALLY DEFERRED NOT VALID"
    )


def downgrade() -> None:
    # A secret that a data key encrypted is lost without the key, so refuse.
    op.execute(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM secrets WHERE data_key_id IS NOT NULL) THEN "
        "RAISE EXCEPTION 'secrets are encrypted with data keys; "
        "restore the old format before the downgrade'; "
        "END IF; END $$"
    )
    op.execute("ALTER TABLE secrets DROP CONSTRAINT IF EXISTS fk_secrets_data_key_id")
    op.execute("ALTER TABLE secrets DROP COLUMN IF EXISTS data_key_id")
    op.drop_table("secret_data_keys")
