from datetime import datetime, timezone
from typing import List, Optional
from uuid import UUID

from sqlalchemy import select, text

from oss.src.core.access.api_keys import commit_key_delete
from oss.src.dbs.postgres.access.api_keys import insert_api_key
from oss.src.core.service_accounts.dtos import (
    DeletedServiceAccount,
    ServiceAccount,
    ServiceAccountCreate,
    ServiceAccountEdit,
    ServiceAccountKey,
    ServiceAccountKeyCreated,
)
from oss.src.core.service_accounts.interfaces import ServiceAccountsDAOInterface
from oss.src.dbs.postgres.service_accounts.dbes import ServiceAccountDBE
from oss.src.dbs.postgres.service_accounts.mappings import (
    map_api_key_row_to_dto,
    map_service_account_dbe_to_dto,
)

_KEY_COLUMNS = "id, prefix, created_at, expiration_date, created_by_id"

_KEY_COUNTS_SQL = """
SELECT service_account_id, count(*) AS key_count
FROM api_keys
WHERE project_id = :project_id
  AND service_account_id = ANY(CAST(:ids AS uuid[]))
GROUP BY service_account_id
"""

_LIST_KEYS_SQL = f"""
SELECT {_KEY_COLUMNS}
FROM api_keys
WHERE project_id = :project_id AND service_account_id = :service_account_id
ORDER BY created_at DESC
"""

_LIST_BINDINGS_SQL = """
SELECT id FROM channel_agents
WHERE project_id = :project_id AND created_by_id = :service_account_id
"""

_DELETE_KEYS_SQL = """
DELETE FROM api_keys
WHERE project_id = :project_id AND service_account_id = :service_account_id
RETURNING id, hashed_key
"""

_DELETE_KEY_SQL = """
DELETE FROM api_keys
WHERE project_id = :project_id
  AND service_account_id = :service_account_id
  AND id = :key_id
RETURNING hashed_key
"""


def _now() -> datetime:
    return datetime.now(timezone.utc)


class ServiceAccountsDAO(ServiceAccountsDAOInterface):
    def __init__(self, *, engine):
        self.engine = engine

    @staticmethod
    def _live(project_id: UUID, service_account_id: UUID):
        return (
            select(ServiceAccountDBE)
            .filter(ServiceAccountDBE.project_id == project_id)
            .filter(ServiceAccountDBE.id == service_account_id)
            .filter(ServiceAccountDBE.deleted_at.is_(None))
        )

    async def _key_counts(self, session, *, project_id: UUID, ids: List[UUID]) -> dict:
        if not ids:
            return {}
        rows = await session.execute(
            text(_KEY_COUNTS_SQL), {"project_id": project_id, "ids": ids}
        )
        return {row.service_account_id: row.key_count for row in rows}

    async def create(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        service_account_create: ServiceAccountCreate,
    ) -> ServiceAccount:
        async with self.engine.session() as session:
            dbe = ServiceAccountDBE(
                project_id=project_id,
                name=service_account_create.name,
                description=service_account_create.description,
                role=service_account_create.role,
                created_at=_now(),
                created_by_id=user_id,
            )
            session.add(dbe)
            await session.commit()
            await session.refresh(dbe)
            return map_service_account_dbe_to_dto(dbe)

    async def fetch(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> Optional[ServiceAccount]:
        async with self.engine.session() as session:
            dbe = (
                await session.execute(self._live(project_id, service_account_id))
            ).scalar_one_or_none()
            if dbe is None:
                return None
            counts = await self._key_counts(
                session, project_id=project_id, ids=[dbe.id]
            )
            return map_service_account_dbe_to_dto(dbe, key_count=counts.get(dbe.id, 0))

    async def query(self, *, project_id: UUID) -> List[ServiceAccount]:
        async with self.engine.session() as session:
            dbes = (
                (
                    await session.execute(
                        select(ServiceAccountDBE)
                        .filter(ServiceAccountDBE.project_id == project_id)
                        .filter(ServiceAccountDBE.deleted_at.is_(None))
                        .order_by(ServiceAccountDBE.created_at.desc())
                    )
                )
                .scalars()
                .all()
            )
            counts = await self._key_counts(
                session, project_id=project_id, ids=[dbe.id for dbe in dbes]
            )
            return [
                map_service_account_dbe_to_dto(dbe, key_count=counts.get(dbe.id, 0))
                for dbe in dbes
            ]

    async def edit(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        service_account_id: UUID,
        #
        service_account_edit: ServiceAccountEdit,
    ) -> Optional[ServiceAccount]:
        async with self.engine.session() as session:
            dbe = (
                await session.execute(
                    self._live(project_id, service_account_id).with_for_update()
                )
            ).scalar_one_or_none()
            if dbe is None:
                return None
            # The row lock above: a concurrent edit waits, so every field of this PUT
            # is written, also a role equal to the one this transaction read.
            dbe.name = service_account_edit.name
            dbe.description = service_account_edit.description
            dbe.role = service_account_edit.role
            dbe.updated_at = _now()
            dbe.updated_by_id = user_id
            await session.commit()
            await session.refresh(dbe)
            counts = await self._key_counts(
                session, project_id=project_id, ids=[dbe.id]
            )
            return map_service_account_dbe_to_dto(dbe, key_count=counts.get(dbe.id, 0))

    async def delete(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        service_account_id: UUID,
    ) -> Optional[DeletedServiceAccount]:
        async with self.engine.session() as session:
            dbe = (
                await session.execute(
                    self._live(project_id, service_account_id).with_for_update()
                )
            ).scalar_one_or_none()
            if dbe is None:
                return None
            now = _now()
            dbe.deleted_at = now
            dbe.deleted_by_id = user_id
            dbe.updated_at = now
            dbe.updated_by_id = user_id
            keys = (
                await session.execute(
                    text(_DELETE_KEYS_SQL),
                    {"project_id": project_id, "service_account_id": dbe.id},
                )
            ).all()
            await commit_key_delete(
                session, hashed_keys=[row.hashed_key for row in keys]
            )
            return DeletedServiceAccount(
                id=service_account_id,
                api_key_ids=[row.id for row in keys],
                hashed_keys=[row.hashed_key for row in keys],
            )

    async def create_key(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> Optional[ServiceAccountKeyCreated]:
        async with self.engine.session() as session:
            # Lock the account, so a delete that runs at the same time cannot leave a
            # key behind it.
            dbe = (
                await session.execute(
                    self._live(project_id, service_account_id).with_for_update()
                )
            ).scalar_one_or_none()
            if dbe is None:
                return None
            row, value = await insert_api_key(
                session,
                project_id=project_id,
                created_by_id=dbe.id,
                service_account_id=dbe.id,
            )
            await session.commit()
            return ServiceAccountKeyCreated(
                api_key=map_api_key_row_to_dto(row), value=value
            )

    async def list_keys(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> List[ServiceAccountKey]:
        async with self.engine.session() as session:
            rows = await session.execute(
                text(_LIST_KEYS_SQL),
                {"project_id": project_id, "service_account_id": service_account_id},
            )
            return [map_api_key_row_to_dto(row) for row in rows]

    async def delete_key(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
        key_id: UUID,
    ) -> Optional[str]:
        async with self.engine.session() as session:
            row = (
                await session.execute(
                    text(_DELETE_KEY_SQL),
                    {
                        "project_id": project_id,
                        "service_account_id": service_account_id,
                        "key_id": key_id,
                    },
                )
            ).first()
            await commit_key_delete(
                session, hashed_keys=[row.hashed_key] if row is not None else []
            )
            return row.hashed_key if row is not None else None

    async def list_binding_ids(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> List[UUID]:
        async with self.engine.session() as session:
            rows = await session.execute(
                text(_LIST_BINDINGS_SQL),
                {"project_id": project_id, "service_account_id": service_account_id},
            )
            return [row.id for row in rows]
