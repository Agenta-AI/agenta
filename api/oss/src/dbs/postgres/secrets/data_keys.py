"""Postgres storage of the data keys, and the start check of every process that uses one."""

from typing import Optional

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection

from oss.src.core.secrets.data_keys import DataKeyRing, get_data_key_ring
from oss.src.core.secrets.dtos import SecretOwner, WrappedDataKey
from oss.src.core.secrets.enums import SecretOwnerKind
from oss.src.core.secrets.sealing import DataKey
from oss.src.core.secrets.security_log import set_workload
from oss.src.core.secrets.types import SecretStorageError
from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_transactions_engine,
)

# The organization of the owner and its data key. The master key names of the install are
# read only when there is none, for the choice of the master key.
_FIND_SQL = """
SELECT o.id AS organization_id, k.id, k.wrapped_key, k.master_key_name,
       CASE WHEN k.id IS NULL THEN ARRAY(
           SELECT DISTINCT master_key_name FROM secret_data_keys
       ) END AS master_key_names
FROM organizations o
LEFT JOIN secret_data_keys k ON k.organization_id = o.id
WHERE o.id = COALESCE(
    CAST(:organization_id AS UUID),
    (SELECT p.organization_id FROM projects p WHERE p.id = CAST(:project_id AS UUID))
)
"""

INSERT_DATA_KEY_SQL = """
INSERT INTO secret_data_keys (id, organization_id, wrapped_key, master_key_name)
VALUES (:id, :organization_id, :wrapped_key, :master_key_name)
ON CONFLICT (organization_id) DO NOTHING
RETURNING id
"""


class SecretDataKeysDAO:
    def __init__(self, *, engine: TransactionsEngine, ring: DataKeyRing):
        self.engine = engine
        self.ring = ring

    async def of_owner(
        self,
        owner: SecretOwner,
        *,
        create: bool,
        connection: Optional[AsyncConnection] = None,
    ) -> Optional[DataKey]:
        """The open data key of the owner's organization. None: the organization has none
        and stays in the old format. Call it before a transaction opens, so no row stays
        locked while the key service answers. A caller that must look again inside its
        transaction passes its `connection`, so the lookup needs no second one."""
        try:
            found = await self._find(owner, connection=connection)
            if found is None:
                return None
            if found.id is None:
                if not create:
                    return None
                new = await self.ring.new_data_key(
                    organization_id=found.organization_id,
                    master_key_names=found.master_key_names,
                )
                if new is None:
                    return None
                wrapped, data_key = new
                if await self._insert(wrapped):
                    self.ring.remember(wrapped, data_key)
                    return data_key
                # Another process was first.
                found = await self._find(owner, connection=connection)
                if found is None or found.id is None:
                    raise SecretStorageError()
        except DBAPIError:
            raise SecretStorageError() from None

        return await self.ring.unwrap(
            WrappedDataKey.model_validate(found, from_attributes=True)
        )

    async def _find(
        self, owner: SecretOwner, *, connection: Optional[AsyncConnection] = None
    ):
        is_project = owner.kind == SecretOwnerKind.PROJECT
        values = {
            "project_id": owner.id if is_project else None,
            "organization_id": (
                None if is_project else owner.organization_id or owner.id
            ),
        }
        if connection is not None:
            return (await connection.execute(text(_FIND_SQL), values)).first()
        async with self.engine.session() as session:
            return (await session.execute(text(_FIND_SQL), values)).first()

    async def _insert(self, wrapped: WrappedDataKey) -> bool:
        async with self.engine.transaction() as connection:
            result = await connection.execute(
                text(INSERT_DATA_KEY_SQL), wrapped.model_dump(mode="python")
            )
            return result.first() is not None


async def check_data_keys(
    *,
    workload: str,
    ring: Optional[DataKeyRing] = None,
    engine: Optional[TransactionsEngine] = None,
) -> None:
    """Refuse to start when the settings do not fit the data keys in the database, or when
    the database gives an error. `workload` names this process in the log lines.

    A table that does not exist yet counts as empty, so a process can start before the
    migration job."""
    ring = ring or get_data_key_ring()
    set_workload(workload)
    async with (engine or get_transactions_engine()).transaction() as connection:
        tables = (
            await connection.execute(
                text(
                    "SELECT to_regclass('secret_data_keys') IS NOT NULL, "
                    "to_regclass('secrets') IS NOT NULL"
                )
            )
        ).one()
        counts = {}
        if tables[0]:
            result = await connection.execute(
                text(
                    "SELECT master_key_name, count(*) FROM secret_data_keys "
                    "GROUP BY master_key_name"
                )
            )
            counts = {name: count for name, count in result.all()}
        has_secrets = bool(
            tables[1]
            and (
                await connection.execute(text("SELECT EXISTS (SELECT 1 FROM secrets)"))
            ).scalar_one()
        )
    await ring.check_start(counts=counts, has_secrets=has_secrets)
