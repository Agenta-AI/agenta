"""Data keys in process memory, and which master key counts.

One `DataKeyRing` per process. Every read and write of a stored secret in the new format
gets its data key here, so the settings and the time limits have one place.
"""

import asyncio
import hmac
import os
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
from uuid import UUID

import uuid_utils.compat as uuid

from oss.src.core.secrets.dtos import WrappedDataKey
from oss.src.core.secrets.master_keys import (
    LOCAL_PREFIX,
    KmsMasterKey,
    LocalMasterKey,
    MasterKey,
    retrieve_exception,
)
from oss.src.core.secrets.security_log import log_refusal
from oss.src.core.secrets.sealing import KEY_BYTES, DataKey
from oss.src.core.secrets.types import (
    DataKeyDoesNotOpen,
    MasterKeyNotAccepted,
    MasterKeyRefused,
    SecretDoesNotOpen,
    MasterKeyMisconfigured,
    MasterKeyUnavailable,
)
from oss.src.utils.env import env, is_unconfigured_key
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

FRESH_SECONDS = 5 * 60
# The longest time in memory, for when the key service is unavailable.
MAX_SECONDS = 60 * 60
RETRY_SECONDS = 10

_SHORT_CRYPT_KEY = 32

_KMS_NAME_MISSING = (
    "AGENTA_SECRETS_KMS_KEY_NAME is not set, but the database has data keys that a "
    "Google Cloud KMS key wrapped. Set it to the name of that key."
)
_KMS_NAME_WRONG = (
    "AGENTA_SECRETS_KMS_KEY_NAME names a key that wrapped none of the data keys in the "
    "database. Set it to the name of the key that did."
)
_MOVE_MISSING = (
    "AGENTA_SECRETS_KMS_KEY_NAME is set, but the stored secrets still depend on "
    "AGENTA_CRYPT_KEY. Set AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true until they have moved."
)
_LOCAL_KEY_NOT_ALLOWED = (
    "The local master key is not allowed next to KMS. Set "
    "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true to move secrets back to it."
)


@dataclass
class _Entry:
    data_key: DataKey
    # Both on the clock of the ring.
    fresh_until: float
    expires_at: float
    # Removes the entry at `expires_at`, also when nobody asks for the key again.
    timer: Optional[asyncio.TimerHandle] = None


# The wrapped bytes are part of the slot, so a changed row is never served from memory.
_Slot = Tuple[UUID, UUID, str, bytes]


def _slot(wrapped: WrappedDataKey) -> _Slot:
    return (
        wrapped.organization_id,
        wrapped.id,
        wrapped.master_key_name,
        wrapped.wrapped_key,
    )


class DataKeyRing:
    def __init__(
        self,
        *,
        crypt_key: str,
        kms: Optional[KmsMasterKey] = None,
        local_key_allowed: bool = False,
        former_crypt_key: str = "",
        clock: Callable[[], float] = time.monotonic,
    ):
        """`former_crypt_key` only opens, and only the command that replaces data keys
        sets it."""
        self._crypt_key = crypt_key
        self._former_crypt_key = former_crypt_key
        self._kms = kms
        # Without KMS, the local master key is the only one.
        self._local_accepted = kms is None or local_key_allowed
        self._clock = clock
        self._local: Optional[LocalMasterKey] = None
        self._entries: Dict[_Slot, _Entry] = {}
        self._loading: Dict[_Slot, asyncio.Future] = {}

    # -- which master key counts ---------------------------------------------------

    def check_old_format_allowed(
        self, *, secret_ids: Sequence[UUID], **place: Any
    ) -> None:
        """Every read of values in the old format asks here first. `place` names the owner
        in the log line."""
        self._check_local_allowed(
            "a value in the old format", secret_ids=secret_ids, **place
        )

    @property
    def accepts_old_format(self) -> bool:
        return self._local_accepted

    def _check_local_allowed(self, what: str, **place: Any) -> None:
        if not self._local_accepted:
            log_refusal(f"{what}, and only KMS counts", **place)
            raise MasterKeyNotAccepted()
        if self._kms is not None:
            log.warning(
                f"[secrets] opened {what} next to KMS, because "
                "AGENTA_SECRETS_LOCAL_KEY_ALLOWED is on"
            )

    async def _local_master_key(self) -> LocalMasterKey:
        if self._local is None:
            self._local = await LocalMasterKey.from_crypt_key(self._crypt_key)
        return self._local

    async def _local_master_keys(self) -> List[LocalMasterKey]:
        """The ones that open a data key: the current one, then the former one. No data key
        was ever wrapped under the placeholder."""
        keys = [await self._local_master_key()]
        if not is_unconfigured_key(self._former_crypt_key):
            keys.append(await LocalMasterKey.from_crypt_key(self._former_crypt_key))
        return keys

    async def local_master_key_names(self) -> List[str]:
        return [key.name for key in await self._local_master_keys()]

    @property
    def crypt_keys(self) -> List[str]:
        """What opens a value in the old format: the current value, then the former one."""
        return [key for key in (self._crypt_key, self._former_crypt_key) if key]

    async def _master_key_of(self, wrapped: WrappedDataKey) -> MasterKey:
        """A key name that only the database knows is never used."""
        name = wrapped.master_key_name
        place = {
            "organization_id": wrapped.organization_id,
            "data_key_id": wrapped.id,
        }
        if self._kms is not None and name == self._kms.name:
            return self._kms
        if name.startswith(LOCAL_PREFIX):
            self._check_local_allowed("a locally wrapped data key", **place)
            for local in await self._local_master_keys():
                if name == local.name:
                    return local
            reason = "AGENTA_CRYPT_KEY differs from the one that wrapped the data key"
        else:
            reason = "AGENTA_SECRETS_KMS_KEY_NAME does not name the key of the data key"
        log_refusal(reason, **place)
        raise MasterKeyNotAccepted()

    async def check_start(self, *, counts: Dict[str, int], has_secrets: bool) -> None:
        """Refuse settings that do not fit the database. `counts` is the number of data
        keys per `master_key_name`."""
        names = _kms_names(counts)
        self._check_kms_name(names)
        if self._kms is not None and not self._local_accepted:
            if has_secrets and not names:
                raise MasterKeyMisconfigured(_MOVE_MISSING)

        usable = {self._kms.name} if self._kms is not None else set()
        if self._local_accepted:
            usable.update(local.name for local in await self._local_master_keys())
            if len(self._crypt_key) < _SHORT_CRYPT_KEY:
                log.warning(
                    "[secrets] AGENTA_CRYPT_KEY is shorter than 32 characters. It "
                    "protects the stored secrets."
                )
        unusable = sum(count for name, count in counts.items() if name not in usable)
        if unusable:
            log.warning(
                "[secrets] some data keys were wrapped by a master key that the settings "
                "do not name. Their secrets do not open.",
                unusable=unusable,
                total=sum(counts.values()),
            )

    def _check_kms_name(self, names: Sequence[str]) -> None:
        if names and self._kms is None:
            raise MasterKeyMisconfigured(_KMS_NAME_MISSING)
        if names and self._kms.name not in names:
            raise MasterKeyMisconfigured(_KMS_NAME_WRONG)

    # -- a new data key --------------------------------------------------------------

    async def master_key_for_new(self, master_key_names: Sequence[str]) -> MasterKey:
        """`master_key_names` are those of all data keys of this install. While local keys
        are allowed next to KMS, only the command makes the first data key under KMS, so
        that every process has the settings by then."""
        kms_names = _kms_names(master_key_names)
        self._check_kms_name(kms_names)
        if self._local_accepted and not kms_names:
            return await self._local_master_key()
        return self._kms

    async def new_data_key(
        self, *, organization_id: UUID, master_key_names: Sequence[str]
    ) -> Tuple[WrappedDataKey, DataKey]:
        """A new data key, wrapped and checked. `master_key_names` as in
        `master_key_for_new`.

        The caller stores it, and calls `remember` only after the commit."""
        master_key = await self.master_key_for_new(master_key_names)
        return await self._wrap_new(master_key, organization_id=organization_id)

    async def master_key_for_replacement(self, *, local: bool) -> MasterKey:
        """The configured master key, or the local one next to KMS when `local`."""
        if self._kms is not None and not local:
            return self._kms
        if not self._local_accepted:
            raise MasterKeyMisconfigured(_LOCAL_KEY_NOT_ALLOWED)
        return await self._local_master_key()

    async def replacement_data_key(
        self,
        master_key: MasterKey,
        *,
        organization_id: UUID,
        master_key_names: Sequence[str],
    ) -> Tuple[WrappedDataKey, DataKey]:
        """As `new_data_key`, under the master key that the operator chose."""
        self._check_kms_name(_kms_names(master_key_names))
        return await self._wrap_new(master_key, organization_id=organization_id)

    async def _wrap_new(
        self, master_key: MasterKey, *, organization_id: UUID
    ) -> Tuple[WrappedDataKey, DataKey]:
        data_key = DataKey(
            id=uuid.uuid7(),
            organization_id=organization_id,
            key=os.urandom(KEY_BYTES),
        )
        binding = {"organization_id": organization_id, "data_key_id": data_key.id}
        try:
            wrapped_key = await master_key.wrap(key=data_key.key, **binding)
            opened = await master_key.unwrap(wrapped_key=wrapped_key, **binding)
            if not hmac.compare_digest(opened, data_key.key):
                raise MasterKeyRefused()
        except (SecretDoesNotOpen, MasterKeyRefused) as error:
            _log_data_key_refusal(error, **binding)
            raise MasterKeyRefused() from None
        return (
            WrappedDataKey(
                id=data_key.id,
                organization_id=organization_id,
                wrapped_key=wrapped_key,
                master_key_name=master_key.name,
            ),
            data_key,
        )

    # -- memory ----------------------------------------------------------------------

    def remember(self, wrapped: WrappedDataKey, data_key: DataKey) -> None:
        self._keep(_slot(wrapped), data_key, since=self._clock())

    def _keep(self, slot: _Slot, data_key: DataKey, *, since: float) -> None:
        entry = _Entry(
            data_key=data_key,
            fresh_until=since + FRESH_SECONDS,
            expires_at=since + MAX_SECONDS,
        )
        self._forget(slot)
        self._entries[slot] = entry
        entry.timer = asyncio.get_running_loop().call_later(
            MAX_SECONDS, self._forget, slot
        )

    def _forget(self, slot: _Slot) -> None:
        entry = self._entries.pop(slot, None)
        if entry is not None and entry.timer is not None:
            entry.timer.cancel()

    async def unwrap(self, wrapped: WrappedDataKey) -> DataKey:
        # Before the memory, so a refusal by the settings holds for every read.
        master_key = await self._master_key_of(wrapped)
        slot = _slot(wrapped)
        entry = self._entries.get(slot)
        if entry is not None and self._clock() < entry.fresh_until:
            return entry.data_key

        # One request for all callers. A caller that stops waiting does not cancel it.
        loading = self._loading.get(slot)
        if loading is None:
            loading = asyncio.ensure_future(self._load(slot, master_key, wrapped))
            self._loading[slot] = loading
            loading.add_done_callback(lambda _: self._loading.pop(slot, None))
            loading.add_done_callback(retrieve_exception)
        try:
            return await asyncio.shield(loading)
        except (DataKeyDoesNotOpen, MasterKeyRefused) as error:
            # Here and not in the shared request, so the line names each caller.
            _log_data_key_refusal(
                error, organization_id=wrapped.organization_id, data_key_id=wrapped.id
            )
            raise

    async def _load(
        self, slot: _Slot, master_key: MasterKey, wrapped: WrappedDataKey
    ) -> DataKey:
        since = self._clock()
        try:
            key = await master_key.unwrap(
                wrapped_key=wrapped.wrapped_key,
                organization_id=wrapped.organization_id,
                data_key_id=wrapped.id,
            )
            if len(key) != KEY_BYTES:
                raise MasterKeyRefused()
        except MasterKeyUnavailable:
            entry = self._entries.get(slot)
            now = self._clock()
            if entry is None or now >= entry.expires_at:
                self._forget(slot)
                raise
            entry.fresh_until = min(now + RETRY_SECONDS, entry.expires_at)
            log.warning(
                "[secrets] KMS is unavailable, a data key in memory is used longer",
                organization_id=str(wrapped.organization_id),
                data_key_id=str(wrapped.id),
            )
            return entry.data_key
        except SecretDoesNotOpen:
            self._forget(slot)
            raise DataKeyDoesNotOpen(data_key_id=wrapped.id) from None
        except BaseException:
            self._forget(slot)
            raise
        data_key = DataKey(
            id=wrapped.id, organization_id=wrapped.organization_id, key=key
        )
        self._keep(slot, data_key, since=since)
        return data_key


def _log_data_key_refusal(error: Exception, **place: Any) -> None:
    log_refusal(
        "the master key refused the data key"
        if isinstance(error, MasterKeyRefused)
        else "the master key does not open the data key",
        **place,
    )


def _kms_names(names) -> Sequence[str]:
    return [name for name in names if not name.startswith(LOCAL_PREFIX)]


_ring: Optional[DataKeyRing] = None


def create_data_key_ring(*, former_crypt_key: str = "") -> DataKeyRing:
    """A ring from the settings. Only the command that replaces data keys passes a former
    value of AGENTA_CRYPT_KEY."""
    name = env.agenta.secrets_kms_key_name
    return DataKeyRing(
        crypt_key=env.agenta.crypt_key,
        kms=KmsMasterKey(name=name) if name else None,
        local_key_allowed=env.agenta.secrets_local_key_allowed,
        former_crypt_key=former_crypt_key,
    )


def get_data_key_ring() -> DataKeyRing:
    """The one ring of this process."""
    global _ring
    if _ring is None:
        _ring = create_data_key_ring()
    return _ring
