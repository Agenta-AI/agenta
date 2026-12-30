"""Postgres storage of the vault, addressed by owner (M5).

Every method takes a `SecretOwner` and maps its kind to the typed columns. Project,
organization and person rows live in three slug spaces (`uq_secrets_project_id_slug`,
`uq_secrets_organization_id_slug`, `uq_secrets_user_slug`). An organization read never
sees a person's row, and a person's read sees only that person's rows.

Two rules hold for every write here:

- Errors carry no values. A write in the old format binds the plaintext JSON as a
  parameter of `pgp_sym_encrypt`, and a read of it binds `AGENTA_CRYPT_KEY`, so a driver
  error (and its traceback) quotes them. Every such `DBAPIError` becomes a domain error
  raised `from None`.
- An organization connection is addressed with `shareable=True`
  (`kind IN ORGANIZATION_SECRET_KINDS AND project_id IS NULL`), so an SSO row is never
  listed, read, changed or deleted as one.

A value has one of two formats. `data_key_id` names the data key that encrypted it (the new
format, `core/secrets/sealing.py`), or is NULL (the old one, which Postgres decrypts). A
write uses the new format, and creates the data key of the organization when it has none.

A project row and an organization row with the same slug are two separate connections. An
agent names the one it uses by scope and slug, so no write checks one against the other.
"""

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from datetime import datetime, timezone
from typing import (
    Any,
    Awaitable,
    Callable,
    Dict,
    List,
    Optional,
    Sequence,
    Tuple,
    TypeVar,
)
from uuid import UUID

import uuid_utils.compat as uuid
from sqlalchemy import column, delete, func, or_, select, table, text
from sqlalchemy.exc import DBAPIError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from oss.src.core.secrets.context import get_crypt_key
from oss.src.core.secrets.data_keys import DataKeyRing, get_data_key_ring
from oss.src.core.secrets.dtos import (
    CachedEffectiveSecrets,
    CreateSecretDTO,
    EffectiveSecrets,
    SealedSecretDTO,
    SecretOwner,
    SecretResponseDTO,
    UpdateSecretDTO,
    WrappedDataKey,
)
from oss.src.core.secrets.enums import (
    ORGANIZATION_SECRET_KINDS,
    PLATFORM_SECRET_KINDS,
    SIGN_IN_SECRET_KINDS,
    SecretAvailability,
    SecretKind,
    SecretOwnerKind,
)
from oss.src.core.secrets.interfaces import AlsoWrite, SecretsDAOInterface
from oss.src.core.secrets.managed import SecretManagementDTO
from oss.src.core.secrets.sealing import DataKey, close_value, open_value
from oss.src.core.secrets.security_log import log_refusal, log_unchecked_delete
from oss.src.core.secrets.types import (
    DataKeyDoesNotOpen,
    MasterKeyNotAccepted,
    ProjectNotInOrganization,
    SecretDoesNotOpen,
    SecretSlugConflict,
    SecretStorageError,
)
from oss.src.dbs.postgres.secrets.data_keys import SecretDataKeysDAO
from oss.src.dbs.postgres.secrets.filters import KIND_LABEL, NOT_PLATFORM_KIND
from oss.src.dbs.postgres.secrets.dbes import (
    SecretDataKeyDBE,
    SecretProjectDBE,
    SecretsDBE,
)
from oss.src.dbs.postgres.secrets.mappings import (
    map_secrets_dbe_to_deleted_dto,
    map_secrets_dbe_to_dto,
    map_secrets_dto_to_dbe,
    map_secrets_dto_to_dbe_update,
)
from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_transactions_engine,
)
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# Longer than a `create` may take, so a second process waits for the first one's row.
PLATFORM_LOCK_TIMEOUT = "60s"
# A statement that failed, a full connection pool, and a database that does not answer.
_STORE_ERRORS = (SQLAlchemyError, OSError)

# Postgres enum labels are the member NAMES.
_ORGANIZATION_KIND_LABELS = ", ".join(
    f"'{kind.name}'" for kind in sorted(ORGANIZATION_SECRET_KINDS)
)
_PLATFORM_KIND_LABELS = ", ".join(
    f"'{kind.name}'" for kind in sorted(PLATFORM_SECRET_KINDS)
)

_COLUMNS = (
    "s.id, s.slug, s.kind::text AS kind, s.data AS encrypted_data, s.data_key_id, "
    "s.project_id, s.organization_id, s.name, s.description, s.created_at, "
    "s.updated_at, s.availability"
)

# ONE statement: the project row's organization and its data key, the project's rows, and
# the shareable organization rows available to the project. An unknown project returns no
# row.
# No ORDER BY: the project's rows come back in the order the project list always had, which
# the "first key of a provider" readers depend on; the organization rows are sorted after.
_LOAD_EFFECTIVE_SQL = f"""
SELECT p.organization_id AS project_organization_id, k.id AS organization_data_key_id, k.wrapped_key,
       k.master_key_name, e.*
FROM projects p
LEFT JOIN secret_data_keys k ON k.organization_id = p.organization_id
LEFT JOIN LATERAL (
    SELECT {_COLUMNS}, false AS from_organization FROM secrets s
    WHERE s.project_id = p.id AND s.kind IS NOT NULL
      AND s.kind::text NOT IN ({_PLATFORM_KIND_LABELS})
    UNION ALL
    SELECT {_COLUMNS}, true AS from_organization FROM secrets s
    WHERE s.project_id IS NULL AND s.user_id IS NULL
      AND s.organization_id = p.organization_id
      AND s.kind IN ({_ORGANIZATION_KIND_LABELS})
      AND (s.availability = 'all_projects' OR EXISTS (SELECT 1 FROM secret_projects sp
           WHERE sp.secret_id = s.id AND sp.project_id = p.id))
) e ON true
WHERE p.id = CAST(:project_id AS UUID)
"""

# Decrypts the bytes that an earlier statement returned, and does not read the rows again:
# a row can move to the new format between the two.
DECRYPT_OLD_FORMAT_SQL = """
SELECT pgp_sym_decrypt(v.value, CAST(:key AS TEXT))
FROM unnest(CAST(:values AS bytea[])) WITH ORDINALITY AS v(value, position)
ORDER BY v.position
"""

# "Wrong key or corrupt data" of pgcrypto.
DOES_NOT_DECRYPT = "39000"

# Holds the data key until the commit, so nobody replaces it under a write that uses it.
_HOLD_DATA_KEY_SQL = "SELECT 1 FROM secret_data_keys WHERE id = :id FOR KEY SHARE"

# Only projects of the organization are inserted; the caller compares the count.
_INSERT_SECRET_PROJECTS_SQL = """
INSERT INTO secret_projects (secret_id, project_id, created_at, created_by_id)
SELECT CAST(:secret_id AS UUID), p.id, now(), CAST(:user_id AS UUID) FROM projects p
WHERE p.id = ANY(CAST(:project_ids AS uuid[])) AND p.organization_id = CAST(:organization_id AS UUID)
ON CONFLICT DO NOTHING
"""

_DELETE_SECRET_PROJECTS_SQL = (
    "DELETE FROM secret_projects WHERE secret_id = CAST(:secret_id AS UUID)"
)

# The default project first: an organization event rides on it.
_LIST_ORGANIZATION_PROJECT_IDS_SQL = (
    "SELECT id FROM projects WHERE organization_id = CAST(:organization_id AS UUID) "
    "ORDER BY is_default DESC, created_at, id"
)


def owner_columns(owner: SecretOwner) -> dict:
    """The typed columns an owner maps to. A user owner is a person inside one
    organization: both columns, no project."""
    if owner.kind == SecretOwnerKind.PROJECT:
        return {"project_id": owner.id}
    if owner.kind == SecretOwnerKind.ORGANIZATION:
        return {"organization_id": owner.id}
    return {"organization_id": owner.organization_id, "user_id": owner.id}


def _require_platform_kind(kind: SecretKind) -> SecretKind:
    if not isinstance(kind, SecretKind) or kind not in PLATFORM_SECRET_KINDS:
        raise ValueError("Only platform secret kinds are allowed here.")
    return kind


def _platform_filter(*, organization_id: UUID, kind: SecretKind) -> list:
    return [
        SecretsDBE.organization_id == organization_id,
        SecretsDBE.project_id.is_(None),
        SecretsDBE.user_id.is_(None),
        SecretsDBE.slug.is_(None),
        KIND_LABEL == kind.name,
    ]


def _owner_filter(owner: SecretOwner, *, shareable: bool = False) -> list:
    columns = owner_columns(owner)
    if "project_id" in columns:
        return [SecretsDBE.project_id == owner.id, NOT_PLATFORM_KIND]
    if "user_id" in columns:
        # Only the owner's own rows in that organization; never an organization row.
        return [
            SecretsDBE.organization_id == owner.organization_id,
            SecretsDBE.user_id == owner.id,
            NOT_PLATFORM_KIND,
        ]
    # Organization rows: no project and no person. A user row is never one.
    filters = [
        SecretsDBE.organization_id == owner.id,
        SecretsDBE.project_id.is_(None),
        SecretsDBE.user_id.is_(None),
        NOT_PLATFORM_KIND,
    ]
    if shareable:
        filters.append(SecretsDBE.kind.in_(sorted(ORGANIZATION_SECRET_KINDS)))
    return filters


# The projects an organization connection is limited to, read in the same statement.
_SELECTED_PROJECT_IDS = func.array(
    select(SecretProjectDBE.project_id)
    .where(SecretProjectDBE.secret_id == SecretsDBE.id)
    .order_by(SecretProjectDBE.project_id)
    .scalar_subquery()
).label("selected_project_ids")


_projects = table("projects", column("id"), column("organization_id"))

# The organization that a row belongs to, for the check of its data key.
ROW_ORGANIZATION_ID = func.coalesce(
    SecretsDBE.organization_id,
    select(_projects.c.organization_id)
    .where(_projects.c.id == SecretsDBE.project_id)
    .scalar_subquery(),
).label("row_organization_id")

_T = TypeVar("_T")


class _DataKeyReplaced(Exception):
    """The organization got another data key after this write loaded it."""


def sqlstate(error: DBAPIError) -> Optional[str]:
    return getattr(getattr(error, "orig", None), "sqlstate", None)


def _shareable_dto(secrets_dbe: SecretsDBE, selected) -> SecretResponseDTO:
    limited = secrets_dbe.availability == SecretAvailability.SELECTED_PROJECTS.value
    return map_secrets_dbe_to_dto(
        secrets_dbe=secrets_dbe,
        selected_project_ids=list(selected or []) if limited else None,
    )


def _conflict_from(
    error: DBAPIError, *, create_secret_dto=None, owner: Optional[SecretOwner] = None
) -> Exception:
    """The domain error for a failed secrets write, never the driver error."""
    message = str(getattr(error, "orig", "") or "")
    if (
        "uq_secrets_project_id_slug" in message
        or "uq_secrets_organization_id_slug" in message
        or "uq_secrets_user_slug" in message
    ):
        # The generic conflict, so a caller writing under a slug it derives (rather than
        # one the user typed) can read the winner and update instead of crashing on a raw
        # driver error.
        slug = create_secret_dto.slug if create_secret_dto is not None else ""
        return SecretSlugConflict(slug=slug or "")
    return SecretStorageError()


def _cached(row) -> SecretResponseDTO | SealedSecretDTO:
    """A row of `load_effective`: still encrypted when it is in the new format."""
    if row.data_key_id is None:
        return map_secrets_dbe_to_dto(secrets_dbe=row)
    return SealedSecretDTO(
        id=row.id,
        slug=row.slug,
        kind=SecretKind[row.kind],
        name=row.name,
        description=row.description,
        created_at=str(row.created_at),
        updated_at=str(row.updated_at),
        availability=row.availability,
        sealed=row.encrypted_data,
    )


def _organization(organization_id: UUID) -> SecretOwner:
    return SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=organization_id)


def _owner_place(owner: SecretOwner) -> dict:
    place = {"owner_kind": owner.kind.value, "owner_id": owner.id}
    if owner.organization_id is not None:
        place["organization_id"] = owner.organization_id
    return place


def _refused_data_key(row, *, organization_id: Optional[UUID]) -> SecretDoesNotOpen:
    log_refusal(
        "the row names a data key of another organization",
        organization_id=organization_id,
        secret_id=row.id,
        data_key_id=row.data_key_id,
    )
    return SecretDoesNotOpen()


def _open_value(
    *,
    data_key: DataKey,
    secret_id: UUID,
    owner: SecretOwner,
    kind: SecretKind,
    sealed: bytes,
) -> str:
    try:
        return open_value(
            data_key=data_key,
            secret_id=secret_id,
            owner=owner,
            kind=kind,
            sealed=sealed,
        )
    except SecretDoesNotOpen:
        log_refusal(
            "the value is damaged or belongs to another row",
            **{
                **_owner_place(owner),
                "organization_id": data_key.organization_id,
                "secret_id": secret_id,
                "data_key_id": data_key.id,
            },
        )
        raise


def _opened(
    row: SealedSecretDTO, *, owner: SecretOwner, data_key: DataKey
) -> SecretResponseDTO:
    value = _open_value(
        data_key=data_key,
        secret_id=row.id,
        owner=owner,
        kind=row.kind,
        sealed=row.sealed,
    )
    fields = row.model_dump(exclude={"sealed", "availability"})
    return map_secrets_dbe_to_dto(
        secrets_dbe=SimpleNamespace(
            **fields,
            **owner_columns(owner),
            availability=row.availability.value,
            data=value,
        )
    )


class SecretsDAO(SecretsDAOInterface):
    def __init__(
        self,
        engine: TransactionsEngine = None,
        data_key_ring: Optional[DataKeyRing] = None,
    ):
        if engine is None:
            engine = get_transactions_engine()
        self.engine = engine
        self._ring = data_key_ring or get_data_key_ring()
        self._data_keys = SecretDataKeysDAO(engine=engine, ring=self._ring)

    # -- opening and closing values ------------------------------------------------

    async def _decrypt_old_format(
        self, session: AsyncSession, rows: Sequence[Any], *, place: dict
    ) -> List[str]:
        """`place` names the owner in the log line of a refusal."""
        place = {**place, "secret_ids": [row.id for row in rows]}
        self._ring.check_old_format_allowed(**place)
        try:
            result = await session.execute(
                text(DECRYPT_OLD_FORMAT_SQL),
                {
                    "key": get_crypt_key(),
                    "values": [row.encrypted_data for row in rows],
                },
            )
            texts = [row[0] for row in result.all()]
        except DBAPIError as error:
            if sqlstate(error) != DOES_NOT_DECRYPT:
                # Only the type and the code: the driver error quotes the key.
                log.warning(
                    "[secrets] the database did not decrypt a value",
                    error=type(error.orig).__name__,
                    sqlstate=sqlstate(error),
                )
                raise SecretStorageError() from None
            texts = [None]
        if None in texts:
            log_refusal("AGENTA_CRYPT_KEY does not open one of these values", **place)
            raise SecretDoesNotOpen()
        return texts

    async def _decrypt_old_rows(self, rows: Sequence[Any], *, place: dict) -> None:
        """Set `data` on the rows in the old format, in a session of its own."""
        old = [row for row in rows if row.data_key_id is None]
        if not old:
            return
        async with self.engine.session() as session:
            texts = await self._decrypt_old_format(session, old, place=place)
        for row, value in zip(old, texts):
            row.data = value

    async def _read(
        self,
        *conditions,
        owner: SecretOwner,
        shareable: bool = False,
        order_by: Sequence[Any] = (),
    ) -> List[SecretResponseDTO]:
        """The owner's rows, opened after the session closes: no connection waits for the
        key service."""
        columns = [SecretsDBE, SecretDataKeyDBE, ROW_ORGANIZATION_ID]
        if shareable:
            columns.append(_SELECTED_PROJECT_IDS)
        async with self.engine.session() as session:
            result = await session.execute(
                select(*columns)
                .outerjoin(
                    SecretDataKeyDBE, SecretDataKeyDBE.id == SecretsDBE.data_key_id
                )
                .where(*_owner_filter(owner, shareable=shareable), *conditions)
                .order_by(*order_by)
            )
            rows = result.all()

        await self.open_rows([row[:3] for row in rows], owner=owner)
        return [
            _shareable_dto(row[0], row[3])
            if shareable
            else map_secrets_dbe_to_dto(secrets_dbe=row[0])
            for row in rows
        ]

    async def open_rows(
        self, rows: Sequence[Tuple[Any, Any, Optional[UUID]]], *, owner: SecretOwner
    ) -> None:
        """Set `data` on rows of either format that a statement returned: the row, its data
        key, and the organization the row belongs to. Every read outside of the project
        cache opens values here. Call it after the session closes, inside `set_crypt_key`.
        """
        await self._decrypt_old_rows(
            [row for row, *_ in rows],
            place={
                **_owner_place(owner),
                "organization_id": rows[0][2] if rows else None,
            },
        )
        for row, key, organization_id in rows:
            if row.data_key_id is None:
                continue
            if key is None or key.organization_id != organization_id:
                raise _refused_data_key(row, organization_id=organization_id)
            self._open(
                row,
                owner=owner,
                data_key=await self._ring.unwrap(
                    WrappedDataKey.model_validate(key, from_attributes=True)
                ),
            )

    @staticmethod
    def _open(secrets_dbe: SecretsDBE, *, owner: SecretOwner, data_key: DataKey):
        secrets_dbe.data = _open_value(
            data_key=data_key,
            secret_id=secrets_dbe.id,
            owner=owner,
            kind=secrets_dbe.kind,
            sealed=secrets_dbe.encrypted_data,
        )

    async def _open_locked(
        self,
        session: AsyncSession,
        secrets_dbe: SecretsDBE,
        *,
        owner: SecretOwner,
        data_key: Optional[DataKey],
    ) -> None:
        """Open a locked row with the data key that was loaded before the transaction."""
        if secrets_dbe.data_key_id is None:
            [secrets_dbe.data] = await self._decrypt_old_format(
                session, [secrets_dbe], place=_owner_place(owner)
            )
        elif data_key is None or data_key.id != secrets_dbe.data_key_id:
            raise _DataKeyReplaced()
        else:
            self._open(secrets_dbe, owner=owner, data_key=data_key)

    def _close(
        self,
        secrets_dbe: SecretsDBE,
        *,
        owner: SecretOwner,
        data_key: Optional[DataKey],
    ) -> None:
        """Encrypt `data` into the column that the write stores."""
        if data_key is not None:
            secrets_dbe.encrypted_data = close_value(
                data_key=data_key,
                secret_id=secrets_dbe.id,
                owner=owner,
                kind=secrets_dbe.kind,
                value=secrets_dbe.data,
            )
            secrets_dbe.data_key_id = data_key.id
            return
        # The owner does not exist, because an organization has a data key by now. So the
        # foreign key refuses this row.
        if not self._ring.accepts_old_format:
            raise SecretStorageError()
        secrets_dbe.encrypted_data = func.pgp_sym_encrypt(
            secrets_dbe.data, get_crypt_key()
        )
        secrets_dbe.data_key_id = None

    async def _with_data_key(
        self,
        owner: SecretOwner,
        write: Callable[[Optional[DataKey]], Awaitable[_T]],
        *,
        create: bool,
        secret_id: Optional[UUID] = None,
    ) -> _T:
        """Load the data key, then run the transaction of `write`. When the data key is
        replaced in between, once more with the new one."""
        for _ in range(2):
            data_key = await self._data_keys.of_owner(owner, create=create)
            try:
                return await write(data_key)
            except _DataKeyReplaced:
                continue
        log_refusal(
            "the data key was replaced twice, or the row names another one",
            secret_id=secret_id,
            **_owner_place(owner),
        )
        raise SecretStorageError()

    @asynccontextmanager
    async def _write_session(self, data_key: Optional[DataKey]):
        """A transaction that holds the data key it encrypts with. The replacement of a
        data key takes the same two locks in the same order: data key, then secrets."""
        async with self.engine.session() as session:
            if data_key is not None:
                held = await session.execute(
                    text(_HOLD_DATA_KEY_SQL), {"id": data_key.id}
                )
                if held.first() is None:
                    raise _DataKeyReplaced()
            yield session

    # -- owner-based CRUD ----------------------------------------------------------

    async def create(
        self,
        *,
        owner: SecretOwner,
        create_secret_dto: CreateSecretDTO,
        management: Optional[SecretManagementDTO] = None,
        availability: Optional[SecretAvailability] = None,
        project_ids: Sequence[UUID] = (),
        user_id: Optional[UUID] = None,
        also_write: Optional[AlsoWrite] = None,
    ) -> SecretResponseDTO:
        """`availability` set is the shareable create: an organization connection with its
        selected projects, answered with them."""
        columns = owner_columns(owner)
        selected = (
            list(dict.fromkeys(project_ids))
            if availability == SecretAvailability.SELECTED_PROJECTS
            else []
        )

        async def write(data_key: Optional[DataKey]) -> SecretsDBE:
            secrets_dbe = map_secrets_dto_to_dbe(
                project_id=columns.get("project_id"),
                organization_id=columns.get("organization_id"),
                user_id=columns.get("user_id"),
                secret_dto=create_secret_dto,
                management=management,
                value_set_by=user_id,
            )
            # The encryption binds the value to the id.
            secrets_dbe.id = uuid.uuid7()
            if availability is not None:
                secrets_dbe.availability = availability.value
                secrets_dbe.created_by_id = user_id
            self._close(secrets_dbe, owner=owner, data_key=data_key)
            async with self._write_session(data_key) as session:
                session.add(secrets_dbe)
                if selected:
                    await session.flush()
                    await self._write_selected_projects(
                        session,
                        organization_id=owner.id,
                        secret_id=secrets_dbe.id,
                        project_ids=selected,
                        user_id=user_id,
                    )
                if also_write is not None:
                    await session.flush()
                    await also_write(session, secrets_dbe.id)
                await session.commit()
            return secrets_dbe

        try:
            secrets_dbe = await self._with_data_key(owner, write, create=True)
        except DBAPIError as error:
            raise _conflict_from(
                error, create_secret_dto=create_secret_dto, owner=owner
            ) from None

        if availability is not None:
            return _shareable_dto(secrets_dbe, sorted(selected))
        return map_secrets_dbe_to_dto(secrets_dbe=secrets_dbe)

    async def get_by_id(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        shareable: bool = False,
    ) -> Optional[SecretResponseDTO]:
        found = await self._read(
            SecretsDBE.id == secret_id, owner=owner, shareable=shareable
        )
        return found[0] if found else None

    async def get_by_slug(
        self,
        *,
        owner: SecretOwner,
        secret_slug: str,
    ) -> Optional[SecretResponseDTO]:
        found = await self._read(SecretsDBE.slug == secret_slug, owner=owner)
        return found[0] if found else None

    async def list(
        self, *, owner: SecretOwner, shareable: bool = False
    ) -> List[SecretResponseDTO]:
        return await self._read(
            owner=owner,
            shareable=shareable,
            order_by=(SecretsDBE.created_at, SecretsDBE.id) if shareable else (),
        )

    async def update(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        update_secret_dto: UpdateSecretDTO,
        user_id: Optional[UUID] = None,
        resolve_update: Optional[
            Callable[[SecretResponseDTO, UpdateSecretDTO], Optional[UpdateSecretDTO]]
        ] = None,
        shareable: bool = False,
        also_write: Optional[AlsoWrite] = None,
    ) -> Optional[SecretResponseDTO]:
        async def write(data_key: Optional[DataKey]) -> Optional[SecretResponseDTO]:
            async with self._write_session(data_key) as session:
                return await self._update_in(
                    session,
                    owner=owner,
                    secret_id=secret_id,
                    update_secret_dto=update_secret_dto,
                    user_id=user_id,
                    resolve_update=resolve_update,
                    shareable=shareable,
                    data_key=data_key,
                    also_write=also_write,
                )

        try:
            return await self._with_data_key(
                owner, write, create=True, secret_id=secret_id
            )
        except DBAPIError as error:
            raise _conflict_from(error) from None

    @staticmethod
    async def _locked(
        session: AsyncSession, *, owner: SecretOwner, secret_id: UUID, shareable: bool
    ):
        """The row under `FOR UPDATE` and, for an organization connection, its selected
        projects (same statement). None when the owner holds no such row."""
        columns = (SecretsDBE, _SELECTED_PROJECT_IDS) if shareable else (SecretsDBE,)
        result = await session.execute(
            select(*columns)
            .where(
                SecretsDBE.id == secret_id, *_owner_filter(owner, shareable=shareable)
            )
            .with_for_update(of=SecretsDBE)
        )
        row = result.first()
        if row is None:
            return None, None
        return row[0], (row[1] if shareable else None)

    async def _update_in(
        self,
        session: AsyncSession,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        update_secret_dto: UpdateSecretDTO,
        user_id: Optional[UUID],
        resolve_update,
        shareable: bool = False,
        data_key: Optional[DataKey] = None,
        also_write: Optional[AlsoWrite] = None,
    ) -> Optional[SecretResponseDTO]:
        # FOR UPDATE lets the domain resolver apply immutable policy and carry-over
        # against the latest committed row before this transaction persists the update.
        secrets_dbe, selected = await self._locked(
            session, owner=owner, secret_id=secret_id, shareable=shareable
        )

        if secrets_dbe is None:
            return None

        await self._open_locked(session, secrets_dbe, owner=owner, data_key=data_key)
        stored_data = secrets_dbe.data

        def dto() -> SecretResponseDTO:
            if shareable:
                return _shareable_dto(secrets_dbe, selected)
            return map_secrets_dbe_to_dto(secrets_dbe=secrets_dbe)

        # Every decision that reads stored state runs HERE, against the locked row.
        # A caller that read the row before this transaction may be holding a snapshot
        # another writer has already replaced; the keep-on-omit carry-over in particular
        # would then write a rotated credential back to its old value.
        if resolve_update is not None:
            resolved = resolve_update(dto(), update_secret_dto)
            # None means the resolver found nothing to change. Returning here leaves the
            # lifecycle columns alone and rolls the transaction back, so a poll that learns
            # nothing costs a read and no write.
            if resolved is None:
                return dto()
            update_secret_dto = resolved

        map_secrets_dto_to_dbe_update(
            secrets_dbe=secrets_dbe,
            update_secret_dto=update_secret_dto,
            user_id=user_id,
        )
        # With a data key, every update encrypts again: it moves a row out of the old
        # format, and the encryption also binds the kind.
        if data_key is not None or secrets_dbe.data != stored_data:
            self._close(secrets_dbe, owner=owner, data_key=data_key)

        if also_write is not None:
            await also_write(session, secrets_dbe.id)

        await session.commit()
        await session.refresh(secrets_dbe)

        return dto()

    async def delete(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        authorize_delete: Optional[Callable[[SecretResponseDTO], None]] = None,
        shareable: bool = False,
    ) -> Optional[SecretResponseDTO]:
        async def write(
            data_key: Optional[DataKey], *, broken_data_key_id: Optional[UUID] = None
        ) -> Optional[SecretResponseDTO]:
            async with self.engine.session() as session:
                secrets_dbe, selected = await self._locked(
                    session, owner=owner, secret_id=secret_id, shareable=shareable
                )
                if secrets_dbe is None:
                    return None
                try:
                    if broken_data_key_id and (
                        secrets_dbe.data_key_id == broken_data_key_id
                    ):
                        raise SecretDoesNotOpen()
                    await self._open_locked(
                        session, secrets_dbe, owner=owner, data_key=data_key
                    )
                except MasterKeyNotAccepted:
                    # Another process, or this one after a change of the settings, can
                    # open the value, so the check of a managed secret must run.
                    raise
                except SecretDoesNotOpen:
                    if secrets_dbe.data_key_id is None:
                        # Postgres gives the same error for a damaged value and for
                        # another AGENTA_CRYPT_KEY, so the value may be intact.
                        raise
                    # The mark of a managed secret is inside the value. The row names its
                    # key, so the value is lost, and the owner may remove it.
                    log_unchecked_delete(secret_id=secret_id, **_owner_place(owner))
                    deleted = map_secrets_dbe_to_deleted_dto(secrets_dbe=secrets_dbe)
                else:
                    deleted = (
                        _shareable_dto(secrets_dbe, selected)
                        if shareable
                        else map_secrets_dbe_to_dto(secrets_dbe=secrets_dbe)
                    )
                    if authorize_delete is not None:
                        authorize_delete(deleted)

                await session.delete(secrets_dbe)
                await session.commit()
                return deleted

        try:
            try:
                return await self._with_data_key(
                    owner, write, create=False, secret_id=secret_id
                )
            except DataKeyDoesNotOpen as error:
                return await write(None, broken_data_key_id=error.data_key_id)
        except _DataKeyReplaced:
            log_refusal(
                "the data key was replaced during the delete",
                secret_id=secret_id,
                **_owner_place(owner),
            )
            raise SecretStorageError() from None
        except DBAPIError as error:
            raise _conflict_from(error) from None

    async def delete_by_owner(self, *, owner: SecretOwner) -> int:
        """Every row of a person owner, in one statement (they left the organization)."""
        if owner.kind != SecretOwnerKind.USER:
            raise ValueError("only a person's rows are deleted by owner")
        async with self.engine.session() as session:
            result = await session.execute(
                delete(SecretsDBE).where(*_owner_filter(owner))
            )
            await session.commit()
            return result.rowcount or 0

    # -- MCP sign-ins ------------------------------------------------------------------

    async def list_by_ids(
        self, *, owner: SecretOwner, secret_ids: Sequence[UUID]
    ) -> List[SecretResponseDTO]:
        return await self._read(SecretsDBE.id.in_(list(secret_ids)), owner=owner)

    async def list_sign_ins(
        self, *, owner: SecretOwner, slugs: Sequence[str]
    ) -> List[SecretResponseDTO]:
        return await self._read(
            SecretsDBE.slug.in_(list(slugs)),
            SecretsDBE.kind.in_(sorted(SIGN_IN_SECRET_KINDS)),
            owner=owner,
        )

    async def delete_sign_ins(
        self, *, organization_id: UUID, project_id: UUID, slugs: Sequence[str]
    ) -> int:
        try:
            async with self.engine.session() as session:
                result = await session.execute(
                    delete(SecretsDBE).where(
                        SecretsDBE.slug.in_(list(slugs)),
                        SecretsDBE.kind.in_(sorted(SIGN_IN_SECRET_KINDS)),
                        or_(
                            SecretsDBE.project_id == project_id,
                            (SecretsDBE.organization_id == organization_id)
                            & SecretsDBE.user_id.is_not(None),
                        ),
                    )
                )
                await session.commit()
                return result.rowcount or 0
        except DBAPIError as error:
            raise _conflict_from(error) from None

    async def has_personal_sign_ins(
        self, *, organization_id: UUID, slugs: Sequence[str]
    ) -> bool:
        async with self.engine.session() as session:
            result = await session.execute(
                select(SecretsDBE.id)
                .where(
                    SecretsDBE.slug.in_(list(slugs)),
                    SecretsDBE.kind.in_(sorted(SIGN_IN_SECRET_KINDS)),
                    SecretsDBE.organization_id == organization_id,
                    SecretsDBE.user_id.is_not(None),
                )
                .limit(1)
            )
            return result.first() is not None

    # -- the effective set (one statement) -----------------------------------------

    async def load_effective(self, *, project_id: UUID) -> CachedEffectiveSecrets:
        async with self.engine.session() as session:
            result = await session.execute(
                text(_LOAD_EFFECTIVE_SQL),
                {"project_id": project_id},
            )
            rows = [SimpleNamespace(**row) for row in result.mappings().all()]

        if not rows:
            return CachedEffectiveSecrets(project_id=project_id)

        # A project with no rows comes back as the LEFT JOIN's empty match (id NULL).
        found = [row for row in rows if row.id]
        organization_id = rows[0].project_organization_id
        await self._decrypt_old_rows(
            found,
            place={"project_id": project_id, "organization_id": organization_id},
        )
        # The key of the project's organization. A row that names another one is refused.
        data_key_id = rows[0].organization_data_key_id
        for row in found:
            if row.data_key_id not in (None, data_key_id):
                raise _refused_data_key(row, organization_id=organization_id)

        return CachedEffectiveSecrets(
            project_id=project_id,
            organization_id=organization_id,
            secrets=[_cached(row) for row in found if not row.from_organization],
            organization=[
                _cached(row)
                for row in sorted(
                    (row for row in found if row.from_organization),
                    key=lambda row: (row.created_at, str(row.id)),
                )
            ],
            data_key=(
                WrappedDataKey(
                    id=data_key_id,
                    organization_id=organization_id,
                    wrapped_key=rows[0].wrapped_key,
                    master_key_name=rows[0].master_key_name,
                )
                if any(row.data_key_id for row in found)
                else None
            ),
        )

    async def open_effective(
        self, *, project_id: UUID, entry: CachedEffectiveSecrets
    ) -> EffectiveSecrets:
        rows = [*entry.secrets, *entry.organization]
        plain_ids = [row.id for row in rows if isinstance(row, SecretResponseDTO)]
        if plain_ids:
            self._ring.check_old_format_allowed(
                project_id=project_id,
                organization_id=entry.organization_id,
                secret_ids=plain_ids,
            )

        def refused(reason: str) -> SecretDoesNotOpen:
            log_refusal(
                f"cached entry: {reason}",
                project_id=project_id,
                organization_id=entry.organization_id,
            )
            return SecretDoesNotOpen()

        data_key = None
        if any(isinstance(row, SealedSecretDTO) for row in rows):
            if (
                entry.data_key is None
                or entry.data_key.organization_id != entry.organization_id
            ):
                raise refused("the data key belongs to another organization")
            data_key = await self._ring.unwrap(entry.data_key)

        def opened(row, owner: SecretOwner) -> SecretResponseDTO:
            if isinstance(row, SecretResponseDTO):
                if row.owner is not None and row.owner != owner:
                    raise refused("a row belongs to another owner")
                return row
            return _opened(row, owner=owner, data_key=data_key)

        project = SecretOwner(kind=SecretOwnerKind.PROJECT, id=project_id)
        secrets = [opened(row, project) for row in entry.secrets]
        organization = []
        if entry.organization:
            if entry.organization_id is None:
                raise refused("organization rows without an organization")
            # The reader of the organization rows compares this organization with the one
            # of the request (`scopes.organization_matches`).
            owner = SecretOwner(
                kind=SecretOwnerKind.ORGANIZATION, id=entry.organization_id
            )
            organization = [opened(row, owner) for row in entry.organization]
        return EffectiveSecrets(
            project_id=project_id,
            organization_id=entry.organization_id,
            secrets=secrets,
            organization=organization,
        )

    # -- organization connections: selected projects ---------------------------------

    async def _write_selected_projects(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        secret_id: UUID,
        project_ids: Sequence[UUID],
        user_id: Optional[UUID],
    ) -> None:
        if not project_ids:
            return
        result = await session.execute(
            text(_INSERT_SECRET_PROJECTS_SQL),
            {
                "secret_id": secret_id,
                "project_ids": list(project_ids),
                "organization_id": organization_id,
                "user_id": user_id,
            },
        )
        if result.rowcount != len(project_ids):
            raise ProjectNotInOrganization(project_ids=list(project_ids))

    async def set_availability(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        availability: SecretAvailability,
        project_ids: Sequence[UUID],
        user_id: Optional[UUID],
    ) -> Optional[SecretResponseDTO]:
        selected = (
            list(dict.fromkeys(project_ids))
            if availability == SecretAvailability.SELECTED_PROJECTS
            else []
        )

        async def write(data_key: Optional[DataKey]) -> Optional[SecretsDBE]:
            async with self.engine.session() as session:
                secrets_dbe, _ = await self._locked(
                    session, owner=owner, secret_id=secret_id, shareable=True
                )
                if secrets_dbe is None:
                    return None
                await self._open_locked(
                    session, secrets_dbe, owner=owner, data_key=data_key
                )
                secrets_dbe.availability = availability.value
                secrets_dbe.updated_at = datetime.now(timezone.utc)
                secrets_dbe.updated_by_id = user_id
                await session.execute(
                    text(_DELETE_SECRET_PROJECTS_SQL), {"secret_id": secret_id}
                )
                await self._write_selected_projects(
                    session,
                    organization_id=owner.id,
                    secret_id=secret_id,
                    project_ids=selected,
                    user_id=user_id,
                )
                await session.commit()
                return secrets_dbe

        try:
            secrets_dbe = await self._with_data_key(
                owner, write, create=False, secret_id=secret_id
            )
        except DBAPIError as error:
            raise _conflict_from(error) from None
        if secrets_dbe is None:
            return None
        return _shareable_dto(secrets_dbe, sorted(selected))

    async def list_organization_project_ids(
        self, *, organization_id: UUID
    ) -> List[UUID]:
        async with self.engine.session() as session:
            result = await session.execute(
                text(_LIST_ORGANIZATION_PROJECT_IDS_SQL),
                {"organization_id": organization_id},
            )
            return [row[0] for row in result.all()]

    # -- platform secrets ----------------------------------------------------------

    async def get_platform_secret(
        self,
        *,
        organization_id: UUID,
        kind: SecretKind,
    ) -> Optional[Dict[str, str]]:
        """Read the organization's platform secret of `kind`, or None when absent."""
        _require_platform_kind(kind)
        try:
            async with self.engine.session() as session:
                result = await session.execute(
                    select(SecretsDBE, SecretDataKeyDBE, ROW_ORGANIZATION_ID)
                    .outerjoin(
                        SecretDataKeyDBE, SecretDataKeyDBE.id == SecretsDBE.data_key_id
                    )
                    .where(
                        *_platform_filter(organization_id=organization_id, kind=kind)
                    )
                    .limit(1)
                )
                row = result.first()
            if row is None:
                return None
            await self.open_rows([row], owner=_organization(organization_id))
        except _STORE_ERRORS:
            raise SecretStorageError() from None
        return json.loads(row[0].data)

    async def create_platform_secret_once(
        self,
        *,
        organization_id: UUID,
        kind: SecretKind,
        create: Callable[[], Awaitable[Dict[str, str]]],
    ) -> Dict[str, str]:
        """Return the organization's platform secret of `kind`, creating it once under a
        per-organization transaction-level advisory lock."""
        _require_platform_kind(kind)
        lock_key = f"platform_secret:{kind.value}:{organization_id}"
        try:
            # `create` cannot be undone, so a data key that does not open stops it here.
            await self._data_keys.of_owner(_organization(organization_id), create=True)
            # One connection of its own. A nested `engine.session()` would commit a shared
            # session and give the lock back before the row is stored.
            async with self.engine.transaction() as connection:
                await connection.execute(
                    text(f"SET LOCAL lock_timeout = '{PLATFORM_LOCK_TIMEOUT}'")
                )
                await connection.execute(
                    text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                    {"key": lock_key},
                )
                found = await connection.execute(
                    select(SecretsDBE.id)
                    .where(
                        *_platform_filter(organization_id=organization_id, kind=kind),
                        # Compared as the enum on purpose: before the migration of the
                        # kind this fails, and `create` must not make what cannot be stored.
                        SecretsDBE.kind == kind,
                    )
                    .limit(1)
                )
                if found.first() is None:
                    payload = await create()
                    await self._add_platform_secret(
                        connection,
                        organization_id=organization_id,
                        kind=kind,
                        payload=payload,
                    )
                    return payload
        except _STORE_ERRORS:
            raise SecretStorageError() from None
        # Another process was first. Opened after the session closes, as every read.
        stored = await self.get_platform_secret(
            organization_id=organization_id, kind=kind
        )
        if stored is None:
            raise SecretStorageError()
        return stored

    async def _add_platform_secret(
        self,
        connection: AsyncConnection,
        *,
        organization_id: UUID,
        kind: SecretKind,
        payload: Dict[str, str],
    ) -> None:
        """Encrypt with the data key of now: `create` took time, and the key can be new
        or replaced since. Then hold it until the commit, as `_write_session`."""
        owner = _organization(organization_id)
        for _ in range(2):
            data_key = await self._data_keys.of_owner(
                owner, create=True, connection=connection
            )
            if data_key is not None:
                held = await connection.execute(
                    text(_HOLD_DATA_KEY_SQL), {"id": data_key.id}
                )
                if held.first() is None:
                    continue
            secrets_dbe = SecretsDBE(
                # The encryption binds the value to the id.
                id=uuid.uuid7(),
                organization_id=organization_id,
                kind=kind,
            )
            secrets_dbe.data = json.dumps(payload)
            self._close(secrets_dbe, owner=owner, data_key=data_key)
            async with AsyncSession(bind=connection) as session:
                session.add(secrets_dbe)
                await session.flush()
            return
        log_refusal("the data key was replaced twice", **_owner_place(owner))
        raise SecretStorageError()
