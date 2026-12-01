from datetime import datetime, timezone
from typing import List, Optional
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy import delete as sa_delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.dialects.postgresql import UUID as PG_UUID, insert
from sqlalchemy.sql.elements import ColumnElement
import uuid_utils.compat as uuid_utils

from oss.src.core.mounts.dtos import Mount, MountCreate, MountEdit, MountQuery
from oss.src.core.sharing.dtos import AccessPolicy
from oss.src.core.mounts.interfaces import MountsDAOInterface
from oss.src.core.mounts.types import (
    ATTACHMENTS_MOUNT_PURPOSE,
    MOUNTS_KEY_ROOT,
    PROTECTED_MOUNT_SLUG_LIKE_ESCAPE,
    MountSlugConflict,
    protected_mount_slug_like_pattern,
)
from oss.src.core.shared.dtos import Windowing

from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_transactions_engine,
)
from oss.src.dbs.postgres.shared.utils import apply_windowing
from oss.src.dbs.postgres.mounts.dbes import MountDBE, MountVisibilityDBE
from oss.src.dbs.postgres.mounts.mappings import (
    map_mount_dbe_to_dto,
    map_mount_dto_to_dbe_create,
    map_mount_dto_to_dbe_edit,
    map_mount_dto_to_dbe_upsert,
)


_projects = sa.table(
    "projects",
    sa.column("id", PG_UUID(as_uuid=True)),
    sa.column("organization_id", PG_UUID(as_uuid=True)),
)


def _organization_storage_prefix_sql(
    *,
    project_id: UUID,
    mount_id: UUID,
) -> ColumnElement[str]:
    """`organization_storage_prefix(...)`, with the organization id read inside the insert.

    `||` keeps the value NULL when the project does not exist, so NOT NULL refuses the row
    instead of storing `mounts//<mount_id>`.
    """
    organization_id = (
        sa.select(sa.cast(_projects.c.organization_id, sa.String))
        .where(_projects.c.id == project_id)
        .scalar_subquery()
    )
    return (
        sa.literal(f"{MOUNTS_KEY_ROOT}/", sa.String)
        + organization_id
        + sa.literal(f"/{mount_id}", sa.String)
    )


class MountsDAO(MountsDAOInterface):
    def __init__(self, engine: TransactionsEngine = None):
        if engine is None:
            engine = get_transactions_engine()
        self.engine = engine

    async def create_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_create: MountCreate,
        #
        visibility: Optional[AccessPolicy] = None,
    ) -> Mount:
        # The id is minted here so the same insert can write the prefix built from it.
        mount_id = uuid_utils.uuid7()
        mount_dbe = map_mount_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            mount_id=mount_id,
            storage_prefix=_organization_storage_prefix_sql(
                project_id=project_id,
                mount_id=mount_id,
            ),
            mount_create=mount_create,
        )

        try:
            async with self.engine.session() as session:
                session.add(mount_dbe)
                if visibility is not None:
                    await session.flush()
                    session.add(
                        _visibility_dbe(
                            project_id=project_id,
                            mount_id=mount_id,
                            user_id=user_id,
                            visibility=visibility,
                        )
                    )
                await session.commit()
                await session.refresh(mount_dbe)
        except IntegrityError as e:
            if "uq_mounts_project_id_slug" in str(e.orig):
                raise MountSlugConflict() from e
            raise

        return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def create_agent_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_create: MountCreate,
        visibility: AccessPolicy,
    ) -> Mount:
        now = datetime.now(timezone.utc)
        mount_id = uuid_utils.uuid7()
        values = map_mount_dto_to_dbe_upsert(
            project_id=project_id,
            user_id=user_id,
            now=now,
            mount_id=mount_id,
            storage_prefix=_organization_storage_prefix_sql(
                project_id=project_id,
                mount_id=mount_id,
            ),
            mount_create=mount_create,
        )
        # A retried create finds the agent's row through `uq_mounts_project_id_agent_id`.
        stmt = (
            insert(MountDBE)
            .values(**values)
            .on_conflict_do_nothing(
                index_elements=["project_id", "agent_id"],
                index_where=MountDBE.agent_id.is_not(None),
            )
            .returning(MountDBE)
        )
        try:
            async with self.engine.session() as session:
                mount_dbe = (await session.execute(stmt)).scalars().first()
                if mount_dbe is not None:
                    session.add(
                        _visibility_dbe(
                            project_id=project_id,
                            mount_id=mount_dbe.id,
                            user_id=user_id,
                            visibility=visibility,
                        )
                    )
                await session.commit()
        except IntegrityError as e:
            if "uq_mounts_project_id_slug" in str(e.orig):
                raise MountSlugConflict() from e
            raise

        if mount_dbe is None:
            return await self.fetch_mount_by_agent_id(
                project_id=project_id,
                agent_id=mount_create.agent_id,
                include_archived=True,
            )
        return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def fetch_mount_by_agent_id(
        self,
        *,
        project_id: UUID,
        #
        agent_id: str,
        include_archived: bool = False,
    ) -> Optional[Mount]:
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.agent_id == agent_id,
            )
            if not include_archived:
                stmt = stmt.where(MountDBE.deleted_at.is_(None))
            mount_dbe = (await session.execute(stmt)).scalars().first()
            return map_mount_dbe_to_dto(mount_dbe=mount_dbe) if mount_dbe else None

    async def list_slugs_with_prefix(
        self,
        *,
        project_id: UUID,
        #
        prefix: str,
    ) -> List[str]:
        escaped = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        async with self.engine.session() as session:
            result = await session.execute(
                select(MountDBE.slug).where(
                    MountDBE.project_id == project_id,
                    MountDBE.slug.like(f"{escaped}%", escape="\\"),
                )
            )
            return list(result.scalars().all())

    async def upsert_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_create: MountCreate,
    ) -> Mount:
        now = datetime.now(timezone.utc)
        # The id is minted here so the same statement can write the prefix built from it. On
        # conflict the existing row keeps its id and its prefix: neither is in `set_`.
        mount_id = uuid_utils.uuid7()
        values = map_mount_dto_to_dbe_upsert(
            project_id=project_id,
            user_id=user_id,
            now=now,
            mount_id=mount_id,
            storage_prefix=_organization_storage_prefix_sql(
                project_id=project_id,
                mount_id=mount_id,
            ),
            mount_create=mount_create,
        )

        stmt = insert(MountDBE).values(**values)
        # On re-bind (same project + slug), keep the original row/id and re-activate it:
        # touch the audit fields and clear any archive, so a re-attached session gets a
        # live mount on the same durable prefix. name/description/flags are left intact.
        # `purpose` is server-owned and derived from the slug, so re-binding backfills it
        # on rows minted before the column existed.
        stmt = stmt.on_conflict_do_update(
            constraint="uq_mounts_project_id_slug",
            set_={
                "updated_at": now,
                "updated_by_id": user_id,
                "deleted_at": None,
                "deleted_by_id": None,
                "purpose": stmt.excluded.purpose,
            },
        ).returning(MountDBE)

        async with self.engine.session() as session:
            result = await session.execute(stmt)
            await session.commit()
            mount_dbe = result.scalars().first()

        return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def fetch_mount(
        self,
        *,
        project_id: UUID,
        #
        mount_id: UUID,
    ) -> Optional[Mount]:
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.id == mount_id,
            )

            result = await session.execute(stmt)
            mount_dbe = result.scalar_one_or_none()

            if not mount_dbe:
                return None

            return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def fetch_mount_by_slug(
        self,
        *,
        project_id: UUID,
        #
        slug: str,
    ) -> Optional[Mount]:
        """Fetch by slug, excluding archived rows for agent-mount reads."""
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.slug == slug,
                MountDBE.deleted_at.is_(None),
            )

            result = await session.execute(stmt)
            mount_dbe = result.scalar_one_or_none()

            if not mount_dbe:
                return None

            return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def edit_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_edit: MountEdit,
    ) -> Optional[Mount]:
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.id == mount_edit.id,
            )

            result = await session.execute(stmt)
            mount_dbe = result.scalar_one_or_none()

            if not mount_dbe:
                return None

            map_mount_dto_to_dbe_edit(
                mount_dbe=mount_dbe,
                user_id=user_id,
                mount_edit=mount_edit,
            )

            await session.commit()
            await session.refresh(mount_dbe)

            return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def archive_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_id: UUID,
    ) -> Optional[Mount]:
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.id == mount_id,
            )

            result = await session.execute(stmt)
            mount_dbe = result.scalar_one_or_none()

            if not mount_dbe:
                return None

            mount_dbe.deleted_at = datetime.now(timezone.utc)
            mount_dbe.deleted_by_id = user_id

            await session.commit()
            await session.refresh(mount_dbe)

            return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def unarchive_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_id: UUID,
    ) -> Optional[Mount]:
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.id == mount_id,
            )

            result = await session.execute(stmt)
            mount_dbe = result.scalar_one_or_none()

            if not mount_dbe:
                return None

            mount_dbe.deleted_at = None
            mount_dbe.deleted_by_id = None
            mount_dbe.updated_by_id = user_id

            await session.commit()
            await session.refresh(mount_dbe)

            return map_mount_dbe_to_dto(mount_dbe=mount_dbe)

    async def delete_by_session_id(
        self,
        *,
        project_id: UUID,
        session_id: str,
    ) -> List[Mount]:
        """Hard delete the mount rows bound to a session. Mounts are semi-
        independent (optional `session_id`, may outlive a session) — this is
        the explicit, session-scoped fan-out (S7/F1, WP5), not a blind
        cascade. Returns the deleted rows so the caller can tear down their
        object-store prefixes."""
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
                MountDBE.session_id == session_id,
            )
            result = await session.execute(stmt)
            mount_dbes = list(result.scalars().all())
            mounts = [map_mount_dbe_to_dto(mount_dbe=dbe) for dbe in mount_dbes]

            if mount_dbes:
                del_stmt = sa_delete(MountDBE).where(
                    MountDBE.project_id == project_id,
                    MountDBE.session_id == session_id,
                )
                await session.execute(del_stmt)
                await session.commit()

        return mounts

    async def query_mounts(
        self,
        *,
        project_id: UUID,
        #
        mount_query: Optional[MountQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[Mount]:
        async with self.engine.session() as session:
            stmt = select(MountDBE).where(
                MountDBE.project_id == project_id,
            )
            # Same protected-mount policy as `is_protected_mount`, in SQL so the exclusion
            # happens before the window's LIMIT rather than shortening the returned page.
            stmt = stmt.where(
                MountDBE.purpose.is_distinct_from(ATTACHMENTS_MOUNT_PURPOSE),
                MountDBE.slug.not_like(
                    protected_mount_slug_like_pattern(),
                    escape=PROTECTED_MOUNT_SLUG_LIKE_ESCAPE,
                ),
            )

            if mount_query:
                if not mount_query.include_archived:
                    stmt = stmt.where(MountDBE.deleted_at.is_(None))

                if mount_query.session_id is not None:
                    stmt = stmt.where(MountDBE.session_id == mount_query.session_id)
                else:
                    stmt = stmt.where(MountDBE.session_id.is_(None))

                if mount_query.agent_id is not None:
                    stmt = stmt.where(MountDBE.agent_id == mount_query.agent_id)

                if mount_query.slugs is not None:
                    stmt = stmt.where(MountDBE.slug.in_(mount_query.slugs))

            else:
                stmt = stmt.where(
                    MountDBE.deleted_at.is_(None),
                    MountDBE.session_id.is_(None),
                )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=MountDBE,
                    attribute="id",
                    order="descending",
                    windowing=windowing,
                )
            else:
                # Consumers index into this list (the web drive picks a mount out of it), so an
                # unordered query made their pick depend on whatever row order Postgres returned.
                stmt = stmt.order_by(MountDBE.created_at.asc(), MountDBE.id.asc())

            result = await session.execute(stmt)

            return [
                map_mount_dbe_to_dto(mount_dbe=dbe) for dbe in result.scalars().all()
            ]


def _visibility_dbe(
    *,
    project_id: UUID,
    mount_id: UUID,
    user_id: UUID,
    visibility: AccessPolicy,
) -> MountVisibilityDBE:
    return MountVisibilityDBE(
        project_id=project_id,
        mount_id=mount_id,
        visibility=visibility.visibility.value,
        owner_user_id=visibility.owner_user_id,
        created_by_id=user_id,
    )
