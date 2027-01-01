"""Postgres implementation of `PrincipalsDAOInterface`.

One statement per call for every principal kind, read through the `fetch_principal`
cache. The cache stores the absence of a principal too, so a repeated unknown id costs
one Redis read. Callers invalidate an entry with `invalidate_principal_cache` after a
key, binding, connection or user change.
"""

from typing import Optional, Sequence
from uuid import UUID

from pydantic import BaseModel, ConfigDict
from sqlalchemy import text

from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRecord,
    PrincipalRef,
    ScopePrincipals,
    UserPrincipals,
)
from oss.src.core.access.interfaces import PrincipalsDAOInterface
from oss.src.dbs.postgres.access.mappings import (
    map_api_key_dbe_to_principal_record,
    map_channel_agent_dbe_to_principal_record,
    map_service_account_dbe_to_principal_record,
    map_user_dbe_to_principal_record,
)
from oss.src.models.db_models import APIKeyDB, UserDB  # noqa: F401  (tables read here)
from oss.src.utils.caching import (
    get_cache,
    invalidate_cache,
    invalidate_cache_entries,
    set_cache,
)


# Records carry fields (`role`, `organization_id`) that pods before service accounts
# refuse, so this release caches them under a new name. Invalidation clears the old
# name too, for the pods of the previous release during the rollout.
# Remove `_PREVIOUS_NAMESPACE` in the next release (service-identity tasks.md 5.5).
_NAMESPACE = "principal_record"
_PREVIOUS_NAMESPACE = "fetch_principal"


class _CachedPrincipal(BaseModel):
    """The cache entry. `record=None` is a cached absence, not a miss."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    record: Optional[PrincipalRecord] = None


def _cache_key(principal: PrincipalRef) -> dict:
    return {"k": principal.kind.value, "id": str(principal.id)}


_FETCH_USER_SQL = """
SELECT u.id FROM users u WHERE u.id = :id
"""

# A key with no service account is active only when its creator is a user: a key
# whose creator has no `users` row fails every request, and the Agenta channel refuses
# it. A service key is active while its account is not deleted. A key marked deleted
# is never active.
_FETCH_API_KEY_SQL = """
SELECT k.id, k.project_id, k.created_by_id, k.expiration_date,
       k.deleted_at IS NULL AS key_live,
       u.id IS NOT NULL AS creator_exists,
       k.service_account_id,
       s.role AS account_role,
       (s.id IS NOT NULL AND s.deleted_at IS NULL) AS account_live,
       p.organization_id
FROM api_keys k
LEFT JOIN users u ON u.id = k.created_by_id
LEFT JOIN service_accounts s
       ON s.id = k.service_account_id AND s.project_id = k.project_id
LEFT JOIN projects p ON p.id = k.project_id
WHERE k.id = :id
"""

_FETCH_SERVICE_ACCOUNT_SQL = """
SELECT s.id, s.project_id, s.role, s.deleted_at IS NULL AS account_live,
       p.organization_id
FROM service_accounts s
JOIN projects p ON p.id = s.project_id
WHERE s.id = :id
"""

_FETCH_INSTALLATION_SQL = """
SELECT a.id, a.project_id, a.created_by_id,
       a.deleted_at IS NULL AS agent_live,
       COALESCE((a.flags->>'is_active')::boolean, true) AS agent_active,
       c.id IS NOT NULL AS connection_exists,
       c.deleted_at IS NULL AS connection_live,
       COALESCE((c.flags->>'is_active')::boolean, true) AS connection_active,
       s.role AS creator_account_role,
       s.deleted_at IS NULL AS creator_account_live,
       p.organization_id
FROM channel_agents a
LEFT JOIN channel_connections c
       ON c.id = a.connection_id AND c.project_id = a.project_id
LEFT JOIN service_accounts s
       ON s.id = a.created_by_id AND s.project_id = a.project_id
LEFT JOIN projects p ON p.id = a.project_id
WHERE a.id = :id
"""


_LIST_USER_PRINCIPALS_SQL = """
SELECT
  ARRAY(SELECT k.id FROM api_keys k WHERE k.created_by_id = :u) AS api_key_ids,
  ARRAY(SELECT a.id FROM channel_agents a WHERE a.created_by_id = :u) AS binding_ids,
  ARRAY(
    SELECT pm.project_id FROM project_members pm WHERE pm.user_id = :u
    UNION
    SELECT p.id FROM projects p
    JOIN organization_members om ON om.organization_id = p.organization_id
    WHERE om.user_id = :u
    UNION
    SELECT k.project_id FROM api_keys k WHERE k.created_by_id = :u
  ) AS project_ids
"""


_LIST_SCOPE_PRINCIPALS_SQL = """
WITH scoped AS (
    SELECT p.id FROM projects p
    WHERE p.id = ANY(CAST(:projects AS uuid[]))
       OR p.organization_id = ANY(CAST(:organizations AS uuid[]))
)
SELECT
  ARRAY(SELECT id FROM scoped) AS project_ids,
  ARRAY(SELECT k.id FROM api_keys k WHERE k.project_id IN (SELECT id FROM scoped))
    AS api_key_ids,
  ARRAY(SELECT a.id FROM channel_agents a WHERE a.project_id IN (SELECT id FROM scoped))
    AS binding_ids,
  ARRAY(SELECT s.id FROM service_accounts s WHERE s.project_id IN (SELECT id FROM scoped))
    AS service_account_ids
"""


class PrincipalsDAO(PrincipalsDAOInterface):
    def __init__(self, *, engine):
        self.engine = engine

    def cache_entry(self, *, principal: PrincipalRef) -> Optional[dict]:
        return {
            "namespace": _NAMESPACE,
            "key": _cache_key(principal),
            "model": _CachedPrincipal,
        }

    def record_from_cache(self, value) -> Optional[PrincipalRecord]:
        return value.record

    async def fetch_principal(
        self,
        *,
        principal: PrincipalRef,
    ) -> Optional[PrincipalRecord]:
        cached = await get_cache(
            namespace=_NAMESPACE,
            key=_cache_key(principal),
            model=_CachedPrincipal,
        )
        if cached is not None:
            return cached.record

        record = await self._read(principal=principal)

        await set_cache(
            namespace=_NAMESPACE,
            key=_cache_key(principal),
            value=_CachedPrincipal(record=record),
        )
        return record

    async def list_user_principals(self, *, user_id: UUID) -> UserPrincipals:
        async with self.engine.session() as session:
            row = (
                await session.execute(text(_LIST_USER_PRINCIPALS_SQL), {"u": user_id})
            ).first()
        return UserPrincipals(
            user_id=user_id,
            api_key_ids=list(row.api_key_ids or []),
            binding_ids=list(row.binding_ids or []),
            project_ids=list(row.project_ids or []),
        )

    async def list_scope_principals(
        self,
        *,
        organization_ids: Sequence[UUID] = (),
        project_ids: Sequence[UUID] = (),
    ) -> ScopePrincipals:
        async with self.engine.session() as session:
            row = (
                await session.execute(
                    text(_LIST_SCOPE_PRINCIPALS_SQL),
                    {
                        "organizations": list(organization_ids),
                        "projects": list(project_ids),
                    },
                )
            ).first()
        return ScopePrincipals(
            project_ids=list(row.project_ids or []),
            api_key_ids=list(row.api_key_ids or []),
            binding_ids=list(row.binding_ids or []),
            service_account_ids=list(row.service_account_ids or []),
        )

    async def invalidate_principals(
        self, *, principals: Sequence[PrincipalRef]
    ) -> Optional[bool]:
        from oss.src.core.access.context import clear_request_memo  # noqa: PLC0415

        clear_request_memo()
        entries = []
        for principal in principals:
            key = _cache_key(principal)
            entries.append({"namespace": _NAMESPACE, "key": key})
            if principal.kind != PrincipalKind.SERVICE_ACCOUNT:
                entries.append({"namespace": _PREVIOUS_NAMESPACE, "key": key})
        return await invalidate_cache_entries(entries)

    async def invalidate_principal(self, *, principal: PrincipalRef) -> Optional[bool]:
        return await invalidate_principal_cache(principal=principal)

    async def fetch_project_organization_id(
        self,
        *,
        project_id: UUID,
    ) -> Optional[UUID]:
        # A project never moves to another organization, so the entry needs no
        # invalidation; a deleted project's entry only names an organization.
        cached = await get_cache(
            namespace="project_organization",
            project_id=str(project_id),
            key={"project_id": str(project_id)},
        )
        if cached:
            return UUID(str(cached))
        async with self.engine.session() as session:
            organization_id = (
                await session.execute(
                    text("SELECT organization_id FROM projects WHERE id = :p"),
                    {"p": project_id},
                )
            ).scalar_one_or_none()
        if organization_id is not None:
            await set_cache(
                namespace="project_organization",
                project_id=str(project_id),
                key={"project_id": str(project_id)},
                value=str(organization_id),
            )
        return organization_id

    async def _read(self, *, principal: PrincipalRef) -> Optional[PrincipalRecord]:
        if principal.kind == PrincipalKind.HUMAN:
            sql, mapper = _FETCH_USER_SQL, map_user_dbe_to_principal_record
        elif principal.kind == PrincipalKind.API_KEY:
            sql, mapper = _FETCH_API_KEY_SQL, map_api_key_dbe_to_principal_record
        elif principal.kind == PrincipalKind.INSTALLATION:
            sql, mapper = (
                _FETCH_INSTALLATION_SQL,
                map_channel_agent_dbe_to_principal_record,
            )
        elif principal.kind == PrincipalKind.SERVICE_ACCOUNT:
            sql, mapper = (
                _FETCH_SERVICE_ACCOUNT_SQL,
                map_service_account_dbe_to_principal_record,
            )
        else:  # pragma: no cover - the enum is closed
            return None

        async with self.engine.session() as session:
            row = (await session.execute(text(sql), {"id": principal.id})).first()

        if row is None:
            return None
        return mapper(row)


async def invalidate_principal_cache(*, principal: PrincipalRef) -> Optional[bool]:
    """A direct delete by key. Returns `None` when the delete failed (or caching is
    off)."""

    from oss.src.core.access.context import clear_request_memo  # noqa: PLC0415

    clear_request_memo()
    cleared = await invalidate_cache(namespace=_NAMESPACE, key=_cache_key(principal))
    if principal.kind != PrincipalKind.SERVICE_ACCOUNT:
        await invalidate_cache(namespace=_PREVIOUS_NAMESPACE, key=_cache_key(principal))
    return cleared
