"""convert api keys to service accounts

The one-time conversion of `service-identity`. Before this release every key acted as
its creator. After it, a key with no service account is a personal key that acts fully
as its user. So no existing key may stay personal: each becomes a service key.

For each (project, creator) that has a key with no service account:

- The creator's role in the project is read with the membership rule both editions use
  (`MembershipPolicy.PROJECT_ROWS`): an organization row and a project row are both
  needed, and the project row's role counts. A deleted user, a missing row or a NULL
  role is no role.
- With a role: one service account named "API keys of {email}" (the creator's email,
  which is unique; the user id when the email is NULL) with that role (`owner` becomes `admin`), and every key
  of the pair, hidden keys included, points to it.
- With no role, or with no creator: the keys are deleted.

The report (one line per project: accounts created, keys moved, and each deleted key
with its prefix, creator and last use) is printed to the hook log before any write.
`api/scripts/service_accounts_preview.py` prints the same report read-only from
`plan()`, to run on a copy of production before the release.

Writes go in batches of `_BATCH` pairs. Stored `(api_key, K)` references of schedules,
subscriptions and evaluation runs are not rewritten: they resolve through the key.
Old pods ignore the new column, so a converted key acts as its creator on them until
new pods serve it. A key an old pod creates after this revision stays personal.

Revision ID: oss000000072
Revises: oss000000071
Create Date: 2026-12-01 00:00:00.000000
"""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Dict, List, Optional, Sequence, Union
from uuid import UUID

import uuid_utils.compat as uuid
from alembic import op
from sqlalchemy import text

revision: str = "oss000000072"
down_revision: Union[str, None] = "oss000000071"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_BATCH = 500

ACCOUNT_NAME = "API keys of {email}"

# One row per key with no service account, with its creator's role in the key's project
# under today's membership rule. The preview script runs this same statement.
PLAN_SQL = """
SELECT
  k.id AS key_id,
  k.prefix,
  k.project_id,
  k.created_by_id,
  k.updated_at AS last_used_at,
  u.id IS NOT NULL AS creator_exists,
  COALESCE(u.email, CAST(u.id AS text)) AS creator_email,
  (
    SELECT pm.role
    FROM project_members pm
    JOIN projects p ON p.id = pm.project_id
    WHERE pm.project_id = k.project_id
      AND pm.user_id = k.created_by_id
      AND EXISTS (
        SELECT 1 FROM organization_members om
        WHERE om.organization_id = p.organization_id
          AND om.user_id = k.created_by_id
      )
    LIMIT 1
  ) AS project_role
FROM api_keys k
LEFT JOIN users u ON u.id = k.created_by_id
WHERE k.service_account_id IS NULL
ORDER BY k.project_id, k.created_by_id, k.id
"""

_INSERT_ACCOUNTS_SQL = """
INSERT INTO service_accounts (project_id, id, name, role, created_at, created_by_id)
SELECT t.project_id, t.id, t.name, t.role, now(), t.created_by_id
FROM unnest(
  CAST(:project_ids AS uuid[]),
  CAST(:account_ids AS uuid[]),
  CAST(:names AS text[]),
  CAST(:roles AS text[]),
  CAST(:creator_ids AS uuid[])
) AS t(project_id, id, name, role, created_by_id)
"""

_MOVE_KEYS_SQL = """
UPDATE api_keys k
SET service_account_id = t.account_id
FROM unnest(
  CAST(:project_ids AS uuid[]),
  CAST(:creator_ids AS uuid[]),
  CAST(:account_ids AS uuid[])
) AS t(project_id, created_by_id, account_id)
WHERE k.project_id = t.project_id
  AND k.created_by_id = t.created_by_id
  AND k.service_account_id IS NULL
"""

_DELETE_KEYS_SQL = """
DELETE FROM api_keys
WHERE id = ANY(CAST(:key_ids AS uuid[])) AND service_account_id IS NULL
"""


@dataclass
class DeletedKey:
    key_id: UUID
    prefix: Optional[str]
    created_by_id: Optional[UUID]
    last_used_at: Optional[datetime]


@dataclass
class NewAccount:
    project_id: UUID
    created_by_id: UUID
    name: str
    role: str
    key_count: int = 0


@dataclass
class ProjectReport:
    project_id: UUID
    accounts: List[NewAccount] = field(default_factory=list)
    deleted_keys: List[DeletedKey] = field(default_factory=list)

    @property
    def keys_moved(self) -> int:
        return sum(account.key_count for account in self.accounts)

    def line(self) -> str:
        deleted = ", ".join(
            f"{key.prefix} (creator {key.created_by_id}, last use "
            f"{key.last_used_at.isoformat() if key.last_used_at else 'none'})"
            for key in self.deleted_keys
        )
        return (
            f"[service_accounts] project={self.project_id} "
            f"accounts_created={len(self.accounts)} keys_moved={self.keys_moved} "
            f"keys_deleted={len(self.deleted_keys)}"
            + (f" deleted=[{deleted}]" if deleted else "")
        )


def account_role(project_role: Optional[str]) -> Optional[str]:
    if not project_role:
        return None
    return "admin" if project_role == "owner" else project_role


def plan(connection) -> List[ProjectReport]:
    """The conversion, read only: one report per project, in project order."""

    reports: Dict[UUID, ProjectReport] = {}
    accounts: Dict[tuple, NewAccount] = {}
    for row in connection.execute(text(PLAN_SQL)).mappings():
        report = reports.setdefault(
            row["project_id"], ProjectReport(project_id=row["project_id"])
        )
        role = (
            account_role(row["project_role"])
            if row["created_by_id"] is not None and row["creator_exists"]
            else None
        )
        if role is None:
            report.deleted_keys.append(
                DeletedKey(
                    key_id=row["key_id"],
                    prefix=row["prefix"],
                    created_by_id=row["created_by_id"],
                    last_used_at=row["last_used_at"],
                )
            )
            continue
        pair = (row["project_id"], row["created_by_id"])
        account = accounts.get(pair)
        if account is None:
            account = NewAccount(
                project_id=row["project_id"],
                created_by_id=row["created_by_id"],
                name=ACCOUNT_NAME.format(email=row["creator_email"]),
                role=role,
            )
            accounts[pair] = account
            report.accounts.append(account)
        account.key_count += 1
    return list(reports.values())


def _batches(items: list) -> list:
    return [items[i : i + _BATCH] for i in range(0, len(items), _BATCH)]


def convert(connection, *, log=print) -> List[ProjectReport]:
    """Plan, log the report, then write. Returns the report."""

    reports = plan(connection)
    for report in reports:
        log(report.line())

    new_accounts = [account for report in reports for account in report.accounts]
    for batch in _batches(new_accounts):
        account_ids = [str(uuid.uuid7()) for _ in batch]
        project_ids = [str(account.project_id) for account in batch]
        creator_ids = [str(account.created_by_id) for account in batch]
        connection.execute(
            text(_INSERT_ACCOUNTS_SQL),
            {
                "project_ids": project_ids,
                "account_ids": account_ids,
                "names": [account.name for account in batch],
                "roles": [account.role for account in batch],
                "creator_ids": creator_ids,
            },
        )
        connection.execute(
            text(_MOVE_KEYS_SQL),
            {
                "project_ids": project_ids,
                "creator_ids": creator_ids,
                "account_ids": account_ids,
            },
        )

    deleted = [str(key.key_id) for report in reports for key in report.deleted_keys]
    for batch in _batches(deleted):
        connection.execute(text(_DELETE_KEYS_SQL), {"key_ids": batch})

    return reports


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    convert(op.get_bind())


def downgrade() -> None:
    # The deleted keys cannot come back. Detaching the moved keys would turn them into
    # personal keys, which acted as their creator before, as they do on old pods.
    op.execute("UPDATE api_keys SET service_account_id = NULL")
    op.execute("DELETE FROM service_accounts")
