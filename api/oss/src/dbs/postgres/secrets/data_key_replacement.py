"""The replacement of data keys: every move of an organization's secrets from one data key,
or from the old format, to a new data key, and the way back to the old format.

One transaction per organization. It locks the organization, its data key and its secrets,
writes every value again, reads back what it wrote and compares, and only then commits. The
master key is used before the transaction opens, so no row waits for the key service."""

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection

from oss.src.core.secrets.data_keys import DataKeyRing
from oss.src.core.secrets.dtos import SecretOwner, WrappedDataKey
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind
from oss.src.core.secrets.master_keys import LOCAL_PREFIX, MasterKey
from oss.src.core.secrets.sealing import DataKey, close_value, open_value
from oss.src.core.secrets.security_log import get_workload, log_refusal
from oss.src.core.secrets.types import (
    MasterKeyMisconfigured,
    MasterKeyNotAccepted,
    SecretDoesNotOpen,
    SecretsError,
    SecretStorageError,
)
from oss.src.dbs.postgres.secrets.dao import (
    DECRYPT_OLD_FORMAT_SQL,
    DOES_NOT_DECRYPT,
    sqlstate,
)
from oss.src.dbs.postgres.secrets.data_keys import INSERT_DATA_KEY_SQL
from oss.src.dbs.postgres.shared.engine import TransactionsEngine
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# How often one organization starts again because somebody wrote at the same time.
_ATTEMPTS = 5
_STILL_WRITTEN = "Other processes keep writing its secrets. Run the command again."
_CRYPT_KEY_OPENS_NOTHING = (
    "AGENTA_CRYPT_KEY opens nothing that is stored, so it is not the value that protects "
    "the secrets. Set it to that value. If you changed it, set AGENTA_CRYPT_KEY_FORMER to "
    "the former value."
)
_PAGE = 500

_DATA_KEY_SQL = """
SELECT k.id, k.organization_id, k.wrapped_key, k.master_key_name,
       EXISTS (SELECT 1 FROM secrets s WHERE s.data_key_id = k.id) AS in_use
FROM secret_data_keys k WHERE k.organization_id = :organization_id
"""

# Two runs of this operation wait for each other here. A write of a secret does not wait.
_LOCK_ORGANIZATION_SQL = (
    "SELECT 1 FROM organizations WHERE id = :organization_id FOR NO KEY UPDATE"
)
# Waits for the writes that hold the data key (`SecretsDAO._write_session`).
_LOCK_DATA_KEY_SQL = """
SELECT id FROM secret_data_keys WHERE organization_id = :organization_id FOR UPDATE
"""

_ROWS_OF_ORGANIZATION = """
FROM secrets s WHERE (
    s.organization_id = :organization_id
    OR s.project_id IN (
        SELECT p.id FROM projects p WHERE p.organization_id = :organization_id
    )
)
"""
_ROWS_SQL = f"""
SELECT s.id, s.kind::text AS kind, s.data, s.data_key_id, s.project_id,
       s.organization_id, s.user_id
{_ROWS_OF_ORGANIZATION} ORDER BY s.id FOR UPDATE OF s
"""
_OLD_FORMAT_IDS_SQL = f"SELECT s.id {_ROWS_OF_ORGANIZATION} AND s.data_key_id IS NULL"

_WRITE_NEW_FORMAT_SQL = (
    "UPDATE secrets SET data = :data, data_key_id = :data_key_id WHERE id = :id"
)
_WRITE_OLD_FORMAT_SQL = (
    "UPDATE secrets SET data = pgp_sym_encrypt(CAST(:value AS TEXT), CAST(:key AS TEXT)), "
    "data_key_id = NULL WHERE id = :id"
)

_COUNTS_SQL = """
SELECT k.master_key_name AS name, count(DISTINCT k.id) AS data_keys,
       count(s.id) AS secrets
FROM secret_data_keys k LEFT JOIN secrets s ON s.data_key_id = k.id
GROUP BY k.master_key_name ORDER BY k.master_key_name
"""
_OLD_FORMAT_PAGE_SQL = """
SELECT id, kind::text AS kind, data FROM secrets
WHERE data_key_id IS NULL AND (CAST(:after AS UUID) IS NULL OR id > :after)
ORDER BY id LIMIT :limit
"""

# The old format sends AGENTA_CRYPT_KEY, and sometimes a value, as a statement parameter. A
# server can log parameters. A superuser can turn that off for one transaction.
_LOG_NO_PARAMETERS_SQL = """
DO $$
DECLARE setting TEXT[];
BEGIN
  FOREACH setting SLICE 1 IN ARRAY ARRAY[
    ['log_parameter_max_length', '0'],
    ['log_parameter_max_length_on_error', '0'],
    ['debug_print_parse', 'off'],
    ['debug_print_rewritten', 'off'],
    ['debug_print_plan', 'off'],
    ['auto_explain.log_min_duration', '-1'],
    ['pgaudit.log_parameter', 'off']
  ] LOOP
    BEGIN
      PERFORM set_config(setting[1], setting[2], true);
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END $$
"""
_LOGS_PARAMETERS_SQL = """
SELECT coalesce(nullif(current_setting('auto_explain.log_min_duration', true), ''), '-1') <> '-1'
    OR coalesce(nullif(current_setting('pgaudit.log_parameter', true), ''), 'off') <> 'off'
    OR (current_setting('log_parameter_max_length') <> '0'
        AND (current_setting('log_statement') NOT IN ('none', 'ddl')
             OR current_setting('log_min_duration_statement') <> '-1'
             OR current_setting('log_min_duration_sample') <> '-1'
             OR current_setting('log_transaction_sample_rate') <> '0'))
"""


class DatabaseLogsParameters(SecretsError):
    def __init__(self):
        super().__init__(
            "This database server can write the keys to its log. Run the command with a "
            "database superuser, or turn off the logging of statement parameters on the "
            "server first."
        )


class ReplacementNotFinished(SecretsError):
    """The message says why, for the operator."""


class _ChangedMeanwhile(Exception):
    """Somebody wrote between the load of the data key and the locks."""


@dataclass
class MasterKeyCount:
    name: str
    data_keys: int
    secrets: int


@dataclass
class DataKeyStatus:
    old_format: int
    # Those that AGENTA_CRYPT_KEY opens, or the former value when it is set.
    old_format_readable: int
    master_keys: List[MasterKeyCount]


@dataclass
class Moved:
    secrets: int
    # In the old format, and no known AGENTA_CRYPT_KEY opens them. They stay as they are.
    unreadable: List[UUID]


_NewKey = Optional[Tuple[WrappedDataKey, DataKey]]


def _owner(row: Any) -> SecretOwner:
    if row.project_id is not None:
        return SecretOwner(kind=SecretOwnerKind.PROJECT, id=row.project_id)
    if row.user_id is not None:
        return SecretOwner.for_user(
            organization_id=row.organization_id, user_id=row.user_id
        )
    return SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=row.organization_id)


def _place(row: Any) -> dict:
    return {"secret_id": row.id, "owner": _owner(row), "kind": SecretKind[row.kind]}


def _names(ids: Sequence[UUID]) -> str:
    return ", ".join(str(one) for one in ids)


class DataKeyReplacement:
    def __init__(self, *, engine: TransactionsEngine, ring: DataKeyRing):
        self.engine = engine
        self.ring = ring

    async def organization_ids(self) -> List[UUID]:
        return await self._scalars("SELECT id FROM organizations ORDER BY id")

    async def status(self) -> DataKeyStatus:
        """Counts only. They do not depend on AGENTA_SECRETS_LOCAL_KEY_ALLOWED."""
        old_format = readable = 0
        after = None
        try:
            async with self.engine.transaction() as connection:
                counts = (await connection.execute(text(_COUNTS_SQL))).all()
                while True:
                    result = await connection.execute(
                        text(_OLD_FORMAT_PAGE_SQL), {"after": after, "limit": _PAGE}
                    )
                    rows = result.all()
                    if not rows:
                        break
                    old_format += len(rows)
                    readable += len(await self._open_old_format(connection, rows))
                    after = rows[-1].id
        except DBAPIError as error:
            raise _storage_error(error) from None
        return DataKeyStatus(
            old_format=old_format,
            old_format_readable=readable,
            master_keys=[MasterKeyCount(**row._mapping) for row in counts],
        )

    async def check_crypt_key(self) -> None:
        """Before the local master key wraps anything. With the wrong AGENTA_CRYPT_KEY, an
        organization without secrets would get a data key that no other process can open."""
        status = await self.status()
        names = {key.name for key in status.master_keys}
        local = {name for name in names if name.startswith(LOCAL_PREFIX)}
        if local:
            fits = not local.isdisjoint(await self.ring.local_master_key_names())
        else:
            fits = names or not status.old_format or status.old_format_readable
        if not fits:
            raise MasterKeyMisconfigured(_CRYPT_KEY_OPENS_NOTHING)

    async def replace(self, organization_id: UUID, *, master_key: MasterKey) -> Moved:
        """A new data key for the organization, also when it has one already."""
        for _ in range(_ATTEMPTS):
            names = await self._scalars(
                "SELECT DISTINCT master_key_name FROM secret_data_keys"
            )
            old = await self._load_data_key(organization_id)
            new = await self.ring.replacement_data_key(
                master_key, organization_id=organization_id, master_key_names=names
            )
            try:
                moved = await self._move(organization_id, old=old, new=new)
            except _ChangedMeanwhile:
                continue
            # A write that found no data key before the commit used the old format.
            late = await self._scalars(
                _OLD_FORMAT_IDS_SQL, organization_id=organization_id
            )
            if not set(late) - set(moved.unreadable):
                return moved
        raise ReplacementNotFinished(_STILL_WRITTEN)

    async def restore_old_format(self, organization_id: UUID) -> Optional[Moved]:
        """Back to AGENTA_CRYPT_KEY, without a data key. None: it had none."""
        for _ in range(_ATTEMPTS):
            old = await self._load_data_key(organization_id)
            if old is None:
                return None
            try:
                return await self._move(organization_id, old=old, new=None)
            except _ChangedMeanwhile:
                continue
        raise ReplacementNotFinished(_STILL_WRITTEN)

    # -- one organization ------------------------------------------------------------

    async def _load_data_key(
        self, organization_id: UUID
    ) -> Optional[Tuple[UUID, Optional[DataKey]]]:
        """The id of the data key, and the key when a secret needs it. So a data key that
        does not open blocks nothing after its secrets are deleted."""
        try:
            async with self.engine.transaction() as connection:
                result = await connection.execute(
                    text(_DATA_KEY_SQL), {"organization_id": organization_id}
                )
                row = result.first()
        except DBAPIError as error:
            raise _storage_error(error) from None
        if row is None:
            return None
        if not row.in_use:
            return row.id, None
        wrapped = WrappedDataKey.model_validate(row, from_attributes=True)
        try:
            return row.id, await self.ring.unwrap(wrapped)
        except MasterKeyNotAccepted:
            # An intact data key: another master key still opens it.
            raise ReplacementNotFinished(
                f"The settings do not accept the master key {row.master_key_name} of its "
                f"data key {row.id}. The secrets are not lost. Do not delete them."
            ) from None
        except SecretDoesNotOpen:
            raise ReplacementNotFinished(
                f"Its data key {row.id} does not open with the master key "
                f"{row.master_key_name}. The log line above names the reason."
            ) from None

    async def _move(
        self,
        organization_id: UUID,
        *,
        old: Optional[Tuple[UUID, Optional[DataKey]]],
        new: _NewKey,
    ) -> Moved:
        try:
            async with self.engine.transaction() as connection:
                rows = await self._lock(connection, organization_id, old=old)
                values = await self._open(connection, organization_id, rows, old=old)
                unreadable = [row.id for row in rows if row.id not in values]
                if rows and not values:
                    log_refusal(
                        "none of the secrets of the organization opens",
                        organization_id=organization_id,
                        secret_ids=unreadable,
                    )
                    raise ReplacementNotFinished(
                        "None of its secrets opens. Check AGENTA_CRYPT_KEY. Secrets: "
                        f"{_names(unreadable)}"
                    )
                await self._write(connection, rows, values, old=old, new=new)
                await self._check(connection, organization_id, values, new=new)
        except DBAPIError as error:
            raise _storage_error(error) from None
        log.info(
            "[secrets] data key replaced" if new else "[secrets] data key removed",
            organization_id=str(organization_id),
            former_data_key_id=str(old[0]) if old else None,
            data_key_id=str(new[0].id) if new else None,
            secrets=len(values),
            unreadable=len(unreadable),
            workload=get_workload(),
        )
        return Moved(secrets=len(values), unreadable=unreadable)

    async def _lock(self, connection, organization_id, *, old) -> List[Any]:
        place = {"organization_id": organization_id}
        organization = await connection.execute(text(_LOCK_ORGANIZATION_SQL), place)
        if organization.first() is None:
            raise ReplacementNotFinished("This organization does not exist.")
        locked = await connection.execute(text(_LOCK_DATA_KEY_SQL), place)
        if locked.scalar_one_or_none() != (old[0] if old else None):
            raise _ChangedMeanwhile()
        return (await connection.execute(text(_ROWS_SQL), place)).all()

    async def _open(self, connection, organization_id, rows, *, old) -> Dict[UUID, str]:
        """The value of each row that opens. Only a row in the old format may be missing."""
        old_format = [row for row in rows if row.data_key_id is None]
        values = {}
        if old_format:
            self.ring.check_old_format_allowed(
                secret_ids=[row.id for row in old_format],
                organization_id=organization_id,
            )
            values = await self._open_old_format(connection, old_format)

        data_key_id, data_key = old or (None, None)
        blocked = []
        for row in rows:
            if row.data_key_id is None:
                continue
            if row.data_key_id == data_key_id and data_key is None:
                raise _ChangedMeanwhile()
            try:
                if row.data_key_id != data_key_id or row.kind is None:
                    raise SecretDoesNotOpen()
                values[row.id] = open_value(
                    data_key=data_key, sealed=row.data, **_place(row)
                )
            except SecretDoesNotOpen:
                blocked.append(row.id)
        if blocked:
            log_refusal(
                "the values do not open with the data key of the organization",
                organization_id=organization_id,
                secret_ids=blocked,
            )
            raise ReplacementNotFinished(
                "These secrets do not open with its data key. Delete them and run the "
                f"command again: {_names(blocked)}"
            )
        return values

    async def _open_old_format(self, connection, rows) -> Dict[UUID, str]:
        # The kind is part of the new format, so a row without one cannot move.
        left = [row for row in rows if row.kind is not None and row.data is not None]
        values: Dict[UUID, str] = {}
        if left:
            await _log_no_parameters(connection)
        for key in self.ring.crypt_keys:
            values.update(await _decrypt(connection, left, key=key))
            left = [row for row in left if row.id not in values]
        return values

    async def _write(self, connection, rows, values, *, old, new) -> None:
        if old is not None:
            await connection.execute(
                text("DELETE FROM secret_data_keys WHERE id = :id"), {"id": old[0]}
            )
        if new is None:
            await _log_no_parameters(connection)
            [key, *_] = self.ring.crypt_keys
            await self._update(
                connection,
                _WRITE_OLD_FORMAT_SQL,
                [
                    {"id": id, "value": value, "key": key}
                    for id, value in values.items()
                ],
            )
            return
        wrapped, data_key = new
        inserted = await connection.execute(
            text(INSERT_DATA_KEY_SQL), wrapped.model_dump(mode="python")
        )
        if inserted.first() is None:
            raise _ChangedMeanwhile()
        await self._update(
            connection,
            _WRITE_NEW_FORMAT_SQL,
            [
                {
                    "id": row.id,
                    "data": close_value(
                        data_key=data_key, value=values[row.id], **_place(row)
                    ),
                    "data_key_id": data_key.id,
                }
                for row in rows
                if row.id in values
            ],
        )

    @staticmethod
    async def _update(connection, sql: str, parameters: List[dict]) -> None:
        if parameters:
            await connection.execute(text(sql), parameters)

    async def _check(self, connection, organization_id, values, *, new) -> None:
        """Read back what the commit would store, open it, and compare every value. The new
        data key was unwrapped through the master key before the transaction."""
        place = {"organization_id": organization_id}
        rows = (await connection.execute(text(_ROWS_SQL), place)).all()
        written = [row for row in rows if row.id in values]
        if new is None:
            [key, *_] = self.ring.crypt_keys
            old_format = [row for row in written if row.data_key_id is None]
            stored = await _decrypt(connection, old_format, key=key)
        else:
            wrapped, data_key = new
            [row] = (await connection.execute(text(_DATA_KEY_SQL), place)).all()
            if (row.id, row.wrapped_key, row.master_key_name) != (
                wrapped.id,
                wrapped.wrapped_key,
                wrapped.master_key_name,
            ):
                log_refusal(
                    "the stored data key differs from the new one",
                    organization_id=organization_id,
                    data_key_id=wrapped.id,
                )
                raise ReplacementNotFinished("The stored data key differs.")
            stored = {}
            for row in written:
                if row.data_key_id != data_key.id:
                    continue
                try:
                    stored[row.id] = open_value(
                        data_key=data_key, sealed=row.data, **_place(row)
                    )
                except SecretDoesNotOpen:
                    continue
        wrong: Set[UUID] = {id for id in values if stored.get(id) != values[id]}
        if wrong:
            log_refusal(
                "the stored values differ from the values that were read",
                organization_id=organization_id,
                secret_ids=sorted(wrong),
            )
            raise ReplacementNotFinished(
                "The check after the encryption failed, so nothing was saved. Secrets: "
                f"{_names(sorted(wrong))}"
            )

    async def _scalars(self, sql: str, **parameters: Any) -> List[Any]:
        try:
            async with self.engine.transaction() as connection:
                result = await connection.execute(text(sql), parameters)
                return list(result.scalars().all())
        except DBAPIError as error:
            raise _storage_error(error) from None


async def _log_no_parameters(connection: AsyncConnection) -> None:
    """Before a key or a value of the old format goes to the server, or refuse."""
    await connection.execute(text(_LOG_NO_PARAMETERS_SQL))
    if (await connection.execute(text(_LOGS_PARAMETERS_SQL))).scalar_one():
        log_refusal("the database server can log the keys, and the user cannot stop it")
        raise DatabaseLogsParameters()


async def _decrypt(
    connection: AsyncConnection, rows: Sequence[Any], *, key: str
) -> Dict[UUID, str]:
    """The values that `key` opens. One value that does not open fails the whole statement,
    so a failed batch is split until that value is alone."""
    if not rows:
        return {}
    try:
        async with connection.begin_nested():
            result = await connection.execute(
                text(DECRYPT_OLD_FORMAT_SQL),
                {"key": key, "values": [row.data for row in rows]},
            )
            return {row.id: value for row, (value,) in zip(rows, result.all())}
    except DBAPIError as error:
        if sqlstate(error) != DOES_NOT_DECRYPT:
            raise
    if len(rows) == 1:
        return {}
    middle = len(rows) // 2
    return {
        **await _decrypt(connection, rows[:middle], key=key),
        **await _decrypt(connection, rows[middle:], key=key),
    }


def _storage_error(error: DBAPIError) -> SecretStorageError:
    """Only the type and the code: the driver error quotes the key and the values."""
    log.error(
        "[secrets] the database gave an error",
        error=type(error.orig).__name__,
        sqlstate=sqlstate(error),
    )
    return SecretStorageError()
