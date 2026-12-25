"""delete hidden api keys

A hidden key (`api_keys.hidden` true) is a key the backend minted for the per-variant
app containers that v0.36.4 removed. The UI never showed it, and no code makes one
today (`insert_api_key` sets `hidden=False`). `oss000000073` moved hidden keys to the
service accounts like every other legacy key, so every member of the project saw them,
and saw an "API keys of {email}" admin account for each creator who held only hidden
keys. Owner decision: delete them.

1. Each live service account whose keys are all hidden is deleted, with its keys (by
   the foreign key cascade). The delete is a hard delete, not the soft delete of the
   app: a soft-deleted converted account makes a rerun of `convert()` of
   `oss000000073` delete its pair's new legacy keys.
2. Every other hidden key is deleted: the ones in an account that also holds a visible
   key (the account stays) and the ones that are still legacy keys.

Stored work is kept running. A hidden key that a schedule, a subscription, an
evaluation run or a session turn names as its principal (`api_key`) stays, and so does
its account. An account that such a row names as its principal (`service_account`), or
that created a channel binding, stays; only its hidden keys go.

The candidate accounts are locked before the delete, and the delete checks again that
they hold no visible key, so a key that a new pod adds at the same time is never lost
through the cascade. The plan is printed to the hook log before any write. Idempotent:
a second run finds nothing to delete. Applies to both editions (the keys live in the
core database, which this chain owns).

Revision ID: oss000000074
Revises: oss000000073
Create Date: 2026-12-02 00:00:00.000000
"""

from dataclasses import dataclass, field
from typing import List, Sequence, Set, Union
from uuid import UUID

from alembic import op
from sqlalchemy import text

revision: str = "oss000000074"
down_revision: Union[str, None] = "oss000000073"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# (key id, its service account id or NULL) of every hidden key.
_HIDDEN_KEYS_SQL = """
SELECT id, service_account_id FROM api_keys WHERE hidden IS TRUE ORDER BY id
"""

# Live accounts that hold at least one hidden key and no other key.
_HIDDEN_ONLY_ACCOUNTS_SQL = """
SELECT s.id
FROM service_accounts s
WHERE s.deleted_at IS NULL
  AND EXISTS (
    SELECT 1 FROM api_keys k
    WHERE k.project_id = s.project_id
      AND k.service_account_id = s.id
      AND k.hidden IS TRUE
  )
  AND NOT EXISTS (
    SELECT 1 FROM api_keys k
    WHERE k.project_id = s.project_id
      AND k.service_account_id = s.id
      AND k.hidden IS NOT TRUE
  )
ORDER BY s.id
"""

# The ids among :key_ids and :account_ids that stored work runs as.
_REFERENCED_SQL = """
SELECT principal_id AS id FROM (
  SELECT principal_kind, principal_id FROM trigger_schedules
  UNION ALL
  SELECT principal_kind, principal_id FROM trigger_subscriptions
  UNION ALL
  SELECT principal_kind, principal_id FROM evaluation_runs
  UNION ALL
  SELECT principal_kind, principal_id FROM session_turns
) AS p
WHERE (p.principal_kind = 'api_key'
       AND p.principal_id = ANY(CAST(:key_ids AS uuid[])))
   OR (p.principal_kind = 'service_account'
       AND p.principal_id = ANY(CAST(:account_ids AS uuid[])))
UNION
SELECT created_by_id AS id FROM channel_agents
WHERE created_by_id = ANY(CAST(:account_ids AS uuid[]))
"""

_LOCK_ACCOUNTS_SQL = """
SELECT id FROM service_accounts
WHERE id = ANY(CAST(:ids AS uuid[]))
ORDER BY id
FOR UPDATE
"""

# Runs after the lock, as its own statement: it sees every key committed before the
# lock was granted, and an account that holds a visible key by then stays.
_DELETE_ACCOUNTS_SQL = """
DELETE FROM service_accounts s
WHERE s.id = ANY(CAST(:ids AS uuid[]))
  AND s.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM api_keys k
    WHERE k.project_id = s.project_id
      AND k.service_account_id = s.id
      AND k.hidden IS NOT TRUE
  )
"""

_DELETE_KEYS_SQL = """
DELETE FROM api_keys
WHERE id = ANY(CAST(:ids AS uuid[]))
  AND hidden IS TRUE
"""


@dataclass
class Plan:
    key_ids: List[UUID] = field(default_factory=list)
    account_ids: List[UUID] = field(default_factory=list)
    kept_key_ids: List[UUID] = field(default_factory=list)
    kept_account_ids: List[UUID] = field(default_factory=list)

    def line(self) -> str:
        return (
            f"[service_accounts] hidden_keys_planned={len(self.key_ids)} "
            f"hidden_only_accounts_planned={len(self.account_ids)} "
            f"hidden_keys_kept={len(self.kept_key_ids)} "
            f"hidden_only_accounts_kept={len(self.kept_account_ids)}"
            + (
                f" kept_keys={[str(key_id) for key_id in self.kept_key_ids]}"
                if self.kept_key_ids
                else ""
            )
            + (
                " kept_accounts="
                f"{[str(account_id) for account_id in self.kept_account_ids]}"
                if self.kept_account_ids
                else ""
            )
        )


def plan(connection) -> Plan:
    """What `delete_hidden_keys()` deletes and keeps, read only."""

    hidden = list(connection.execute(text(_HIDDEN_KEYS_SQL)))
    candidates = list(connection.execute(text(_HIDDEN_ONLY_ACCOUNTS_SQL)).scalars())
    if not hidden:
        return Plan()

    referenced: Set[UUID] = set(
        connection.execute(
            text(_REFERENCED_SQL),
            {
                "key_ids": [str(row.id) for row in hidden],
                "account_ids": [str(account_id) for account_id in candidates],
            },
        ).scalars()
    )
    kept_keys = [row for row in hidden if row.id in referenced]
    # An account that holds a kept key stays, or the cascade would delete the key.
    holding_kept = {row.service_account_id for row in kept_keys}
    return Plan(
        key_ids=[row.id for row in hidden if row.id not in referenced],
        account_ids=[
            account_id
            for account_id in candidates
            if account_id not in referenced and account_id not in holding_kept
        ],
        kept_key_ids=[row.id for row in kept_keys],
        kept_account_ids=[
            account_id
            for account_id in candidates
            if account_id in referenced or account_id in holding_kept
        ],
    )


def delete_hidden_keys(connection, *, log=print) -> Plan:
    """Log the plan, then delete the planned accounts (their keys go with them) and
    the planned hidden keys. Returns the plan."""

    planned = plan(connection)
    log(planned.line())
    if planned.account_ids:
        ids = [str(account_id) for account_id in planned.account_ids]
        connection.execute(text(_LOCK_ACCOUNTS_SQL), {"ids": ids}).all()
        connection.execute(text(_DELETE_ACCOUNTS_SQL), {"ids": ids})
    if planned.key_ids:
        connection.execute(
            text(_DELETE_KEYS_SQL),
            {"ids": [str(key_id) for key_id in planned.key_ids]},
        )
    return planned


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    delete_hidden_keys(op.get_bind())


def downgrade() -> None:
    # The deleted keys and accounts cannot come back. The hidden keys served app
    # containers that no release runs since v0.36.4.
    pass
