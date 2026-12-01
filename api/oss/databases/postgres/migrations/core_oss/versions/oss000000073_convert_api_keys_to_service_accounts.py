"""convert api keys to service accounts

The conversion of `service-identity`. Before this release every key acted as its
creator. After it, a key is a service key (`service_account_id`), a personal key
(`is_personal`, set only by new code) or a legacy key (neither), which still acts as its
creator. Owner decision: no existing key becomes personal; each becomes a service key.

For each (project, creator) that has a legacy key:

- The creator's role in the project is read with the membership rule both editions use
  (`MembershipPolicy.PROJECT_ROWS`): an organization row and a project row are both
  needed, and the project row's role counts. A deleted user, a missing row or a NULL
  role is no role.
- With a role: the keys of the pair, hidden keys included, move to the pair's service
  account "API keys of {email}" (the creator's email, which is unique; the user id when
  the email is NULL), with that role (`owner` becomes `admin`). A live account of that
  name made for the creator by an earlier run is reused, so a rerun makes no second one.
- With no role, or with no creator: the keys are deleted.

The report (one line per project: accounts created and reused, keys moved, and each
deleted key with its prefix, creator and `updated_at`) is printed to the hook log
before any write. `api/scripts/service_accounts_preview.py` prints the same report
read-only from `plan()`, to run on a copy of production before the release.

`convert()` is idempotent: it touches only legacy keys. Old pods keep creating legacy
keys during the rollout (they do not know `is_personal`); those act as their creator,
as before, and the next release runs `convert()` again for them (tasks.md 5.4).

Writes go in batches of `_BATCH` keys. Stored `(api_key, K)` references of schedules,
subscriptions and evaluation runs are not rewritten: they resolve through the key.

Revision ID: oss000000073
Revises: oss000000072
Create Date: 2026-12-01 00:00:00.000000
"""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Dict, List, Optional, Sequence, Union
from uuid import UUID

import uuid_utils.compat as uuid
from alembic import op
from sqlalchemy import text

revision: str = "oss000000073"
down_revision: Union[str, None] = "oss000000072"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_BATCH = 500

ACCOUNT_NAME = "API keys of {email}"

# One row per legacy key, with its creator's role in the key's project under today's
# membership rule, and the pair's account from an earlier run. The preview script runs
# this same statement.
PLAN_SQL = """
SELECT
  k.id AS key_id,
  k.prefix,
  k.project_id,
  k.created_by_id,
  k.updated_at,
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
  ) AS project_role,
  (
    SELECT s.id
    FROM service_accounts s
    WHERE s.project_id = k.project_id
      AND s.created_by_id = k.created_by_id
      AND s.name = 'API keys of ' || COALESCE(u.email, CAST(u.id AS text))
      AND s.deleted_at IS NULL
    ORDER BY s.created_at, s.id
    LIMIT 1
  ) AS existing_account_id
FROM api_keys k
LEFT JOIN users u ON u.id = k.created_by_id
WHERE k.service_account_id IS NULL AND NOT k.is_personal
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
  CAST(:key_ids AS uuid[]),
  CAST(:account_ids AS uuid[])
) AS t(key_id, account_id)
WHERE k.id = t.key_id
  AND k.service_account_id IS NULL
  AND NOT k.is_personal
"""

_DELETE_KEYS_SQL = """
DELETE FROM api_keys
WHERE id = ANY(CAST(:key_ids AS uuid[]))
  AND service_account_id IS NULL
  AND NOT is_personal
"""


@dataclass
class DeletedKey:
    key_id: UUID
    prefix: Optional[str]
    created_by_id: Optional[UUID]
    updated_at: Optional[datetime]


@dataclass
class Account:
    """The service account of one (project, creator): new, or reused from an earlier
    run (`existing_id`)."""

    project_id: UUID
    created_by_id: UUID
    name: str
    role: str
    existing_id: Optional[UUID] = None
    key_ids: List[UUID] = field(default_factory=list)

    @property
    def key_count(self) -> int:
        return len(self.key_ids)


@dataclass
class ProjectReport:
    project_id: UUID
    accounts: List[Account] = field(default_factory=list)
    deleted_keys: List[DeletedKey] = field(default_factory=list)

    @property
    def keys_moved(self) -> int:
        return sum(account.key_count for account in self.accounts)

    @property
    def accounts_created(self) -> int:
        return sum(1 for account in self.accounts if account.existing_id is None)

    def line(self) -> str:
        deleted = ", ".join(
            f"{key.prefix} (creator {key.created_by_id}, updated "
            f"{key.updated_at.isoformat() if key.updated_at else 'never'})"
            for key in self.deleted_keys
        )
        return (
            f"[service_accounts] project={self.project_id} "
            f"accounts_created={self.accounts_created} "
            f"accounts_reused={len(self.accounts) - self.accounts_created} "
            f"keys_moved={self.keys_moved} "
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
    accounts: Dict[tuple, Account] = {}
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
                    updated_at=row["updated_at"],
                )
            )
            continue
        pair = (row["project_id"], row["created_by_id"])
        account = accounts.get(pair)
        if account is None:
            account = Account(
                project_id=row["project_id"],
                created_by_id=row["created_by_id"],
                name=ACCOUNT_NAME.format(email=row["creator_email"]),
                role=role,
                existing_id=row["existing_account_id"],
            )
            accounts[pair] = account
            report.accounts.append(account)
        account.key_ids.append(row["key_id"])
    return list(reports.values())


def _batches(items: list) -> list:
    return [items[i : i + _BATCH] for i in range(0, len(items), _BATCH)]


def convert(connection, *, log=print) -> List[ProjectReport]:
    """Plan, log the report, then write. Idempotent: only legacy keys are touched, and
    a pair's account from an earlier run is reused. Returns the report."""

    reports = plan(connection)
    for report in reports:
        log(report.line())

    accounts = [account for report in reports for account in report.accounts]
    new_accounts = [account for account in accounts if account.existing_id is None]
    account_ids = {id(account): account.existing_id for account in accounts}
    for batch in _batches(new_accounts):
        ids = [str(uuid.uuid7()) for _ in batch]
        for account, account_id in zip(batch, ids):
            account_ids[id(account)] = account_id
        connection.execute(
            text(_INSERT_ACCOUNTS_SQL),
            {
                "project_ids": [str(account.project_id) for account in batch],
                "account_ids": ids,
                "names": [account.name for account in batch],
                "roles": [account.role for account in batch],
                "creator_ids": [str(account.created_by_id) for account in batch],
            },
        )

    moves = [
        (str(key_id), str(account_ids[id(account)]))
        for account in accounts
        for key_id in account.key_ids
    ]
    for batch in _batches(moves):
        connection.execute(
            text(_MOVE_KEYS_SQL),
            {
                "key_ids": [key_id for key_id, _ in batch],
                "account_ids": [account_id for _, account_id in batch],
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
    # The deleted keys cannot come back. Detached keys are legacy keys again, which act
    # as their creator, as before.
    op.execute("UPDATE api_keys SET service_account_id = NULL")
    op.execute("DELETE FROM service_accounts")
