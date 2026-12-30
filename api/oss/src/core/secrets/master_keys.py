"""The master key: it wraps (encrypts) data keys, and never a stored secret.

Two kinds. The local one is derived from `AGENTA_CRYPT_KEY`. The other one is a key in
Google Cloud KMS, which this process can use but never sees.
"""

import asyncio
import base64
import binascii
import hashlib
import re
import ssl
import time
from abc import ABC, abstractmethod
from functools import lru_cache
from typing import Any, Callable, Optional, Tuple
from uuid import UUID

import httpx
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from oss.src.core.secrets.sealing import KEY_BYTES, data_key_aad, seal, unseal
from oss.src.core.secrets.security_log import get_workload, log_refusal
from oss.src.core.secrets.types import (
    MasterKeyRefused,
    SecretDoesNotOpen,
    MasterKeyMisconfigured,
    MasterKeyUnavailable,
)
from oss.src.utils.env import is_unconfigured_key
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

LOCAL_PREFIX = "local:"


def misconfigured(message: str) -> MasterKeyMisconfigured:
    """The error for settings that do not fit, after its log line."""
    log_refusal(message)
    return MasterKeyMisconfigured(message)


class MasterKey(ABC):
    # What `secret_data_keys.master_key_name` says about a data key this one wrapped.
    name: str

    @abstractmethod
    async def wrap(
        self, *, key: bytes, organization_id: UUID, data_key_id: UUID
    ) -> bytes:
        raise NotImplementedError

    @abstractmethod
    async def unwrap(
        self, *, wrapped_key: bytes, organization_id: UUID, data_key_id: UUID
    ) -> bytes:
        """Raises `MasterKeyUnavailable` only when a later try can succeed."""
        raise NotImplementedError


# -- the local master key --------------------------------------------------------------

# Part of the stored format, like the two labels: a change makes every data key that the
# local master key wrapped unreadable.
_SCRYPT_SALT = b"agenta:secrets-master-key-salt:v1"
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2**16, 8, 2


def _hkdf(*, material: bytes, label: bytes, length: int) -> bytes:
    return HKDF(algorithm=SHA256(), length=length, salt=None, info=label).derive(
        material
    )


@lru_cache(maxsize=4)
def _derive_local(crypt_key: str) -> Tuple[bytes, str]:
    """The key and its id. Scrypt keeps a short `AGENTA_CRYPT_KEY` slow to guess from the
    id, which is stored and logged."""
    material = hashlib.scrypt(
        crypt_key.encode(),
        salt=_SCRYPT_SALT,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        maxmem=2 * 128 * _SCRYPT_N * _SCRYPT_R,
        dklen=KEY_BYTES,
    )
    key = _hkdf(
        material=material, label=b"agenta:secrets-master-key:v1", length=KEY_BYTES
    )
    key_id = _hkdf(
        material=material, label=b"agenta:secrets-master-key-id:v1", length=8
    )
    return key, key_id.hex()


class LocalMasterKey(MasterKey):
    def __init__(self, *, key: bytes, key_id: str):
        self._key = key
        self.name = f"{LOCAL_PREFIX}{key_id}"

    @classmethod
    async def from_crypt_key(cls, crypt_key: str) -> "LocalMasterKey":
        if is_unconfigured_key(crypt_key):
            raise misconfigured(
                "AGENTA_CRYPT_KEY is required and must not use the placeholder. It "
                "protects the stored secrets."
            )
        key, key_id = await asyncio.to_thread(_derive_local, crypt_key)
        return cls(key=key, key_id=key_id)

    async def wrap(
        self, *, key: bytes, organization_id: UUID, data_key_id: UUID
    ) -> bytes:
        return seal(
            key=self._key,
            plaintext=key,
            aad=data_key_aad(organization_id=organization_id, data_key_id=data_key_id),
        )

    async def unwrap(
        self, *, wrapped_key: bytes, organization_id: UUID, data_key_id: UUID
    ) -> bytes:
        return unseal(
            key=self._key,
            sealed=wrapped_key,
            aad=data_key_aad(organization_id=organization_id, data_key_id=data_key_id),
        )


# -- Google Cloud KMS ------------------------------------------------------------------

KMS_REQUEST_SECONDS = 2.0
_KMS_ATTEMPTS = 2
_KMS_URL = "https://cloudkms.googleapis.com/v1"
_KMS_SCOPE = "https://www.googleapis.com/auth/cloudkms"
_KMS_KEY_NAME = re.compile(
    r"projects/[\w.:-]+/locations/[\w-]+/keyRings/[\w-]+/cryptoKeys/[\w-]+", re.ASCII
)


def _crc32c_table() -> Tuple[int, ...]:
    table = []
    for value in range(256):
        for _ in range(8):
            value = (value >> 1) ^ (0x82F63B78 if value & 1 else 0)
        table.append(value)
    return tuple(table)


_CRC32C_TABLE = _crc32c_table()


def _crc32c(data: bytes) -> str:
    """CRC-32C as KMS writes it: an int64, which JSON holds as text."""
    crc = 0xFFFFFFFF
    for byte in data:
        crc = _CRC32C_TABLE[(crc ^ byte) & 0xFF] ^ (crc >> 8)
    return str(crc ^ 0xFFFFFFFF)


def _is_unavailable_status(status: int) -> bool:
    return status == 429 or status >= 500


def _is_unavailable_token_error(error: Optional[BaseException]) -> bool:
    """Whether the identity token service timed out or had a server error. Everything
    else, a disabled identity for example, is a refusal."""
    from google.auth.exceptions import (  # noqa: PLC0415 - only installs with KMS need it
        GoogleAuthError,
        TransportError,
    )

    while error is not None:
        if isinstance(error, GoogleAuthError) and error.retryable:
            return True
        if isinstance(error, TransportError):
            # google-auth puts the answer of the metadata server into the second argument
            # when it had one.
            if len(error.args) > 1:
                status = getattr(error.args[1], "status", None)
                return isinstance(status, int) and _is_unavailable_status(status)
            return not isinstance(error.__cause__, ValueError)
        error = error.__cause__
    return False


class GoogleAccessToken:
    """The access token of the identity this process runs as."""

    def __init__(self):
        self._credentials: Any = None
        self._refresh: Optional[asyncio.Future] = None

    def _refresh_now(self) -> None:
        import google.auth  # noqa: PLC0415 - only installs with KMS need it
        from google.auth.transport.requests import Request  # noqa: PLC0415

        if self._credentials is None:
            self._credentials, _ = google.auth.default(scopes=[_KMS_SCOPE])
        self._credentials.refresh(Request())

    async def get(self) -> str:
        if self._credentials is None or not self._credentials.valid:
            # The library blocks, and a thread cannot be cancelled. So all callers share
            # one refresh, also when some of them stop waiting.
            if self._refresh is None or self._refresh.done():
                self._refresh = asyncio.ensure_future(
                    asyncio.to_thread(self._refresh_now)
                )
                self._refresh.add_done_callback(retrieve_exception)
            await asyncio.shield(self._refresh)
        return self._credentials.token


@lru_cache(maxsize=1)
def _tls_context() -> ssl.SSLContext:
    return httpx.create_ssl_context()


def retrieve_exception(future: asyncio.Future) -> None:
    """Keep asyncio from logging a failure that nobody waits for any more."""
    if not future.cancelled():
        future.exception()


class KmsMasterKey(MasterKey):
    def __init__(
        self,
        *,
        name: str,
        access_token: Optional[Callable[[], Any]] = None,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ):
        if not _KMS_KEY_NAME.fullmatch(name):
            raise misconfigured(
                "AGENTA_SECRETS_KMS_KEY_NAME must have the form "
                "projects/<project>/locations/<location>/keyRings/<ring>/cryptoKeys/<key>."
            )
        self.name = name
        self._access_token = access_token or GoogleAccessToken().get
        self._transport = transport

    async def wrap(
        self, *, key: bytes, organization_id: UUID, data_key_id: UUID
    ) -> bytes:
        aad = data_key_aad(organization_id=organization_id, data_key_id=data_key_id)
        return await self._request(
            "encrypt",
            {
                "plaintext": _encode(key),
                "plaintextCrc32c": _crc32c(key),
                "additionalAuthenticatedData": _encode(aad),
                "additionalAuthenticatedDataCrc32c": _crc32c(aad),
            },
            check=self._wrapped_key,
            organization_id=organization_id,
            data_key_id=data_key_id,
        )

    async def unwrap(
        self, *, wrapped_key: bytes, organization_id: UUID, data_key_id: UUID
    ) -> bytes:
        aad = data_key_aad(organization_id=organization_id, data_key_id=data_key_id)
        return await self._request(
            "decrypt",
            {
                "ciphertext": _encode(wrapped_key),
                "ciphertextCrc32c": _crc32c(wrapped_key),
                "additionalAuthenticatedData": _encode(aad),
                "additionalAuthenticatedDataCrc32c": _crc32c(aad),
            },
            check=_unwrapped_key,
            organization_id=organization_id,
            data_key_id=data_key_id,
        )

    def _wrapped_key(self, answer: dict) -> bytes:
        wrapped_key = _decode(answer["ciphertext"])
        if (
            not answer["name"].startswith(f"{self.name}/cryptoKeyVersions/")
            or answer.get("verifiedPlaintextCrc32c") is not True
            or answer.get("verifiedAdditionalAuthenticatedDataCrc32c") is not True
            or str(answer["ciphertextCrc32c"]) != _crc32c(wrapped_key)
        ):
            raise MasterKeyRefused()
        return wrapped_key

    async def _request(
        self,
        operation: str,
        body: dict,
        *,
        check: Callable[[dict], bytes],
        organization_id: UUID,
        data_key_id: UUID,
    ) -> bytes:
        for _ in range(_KMS_ATTEMPTS):
            started = time.monotonic()
            # A cancelled request keeps this value.
            result = "cancelled"
            try:
                key = await self._attempt(operation, body, check)
                result = "ok"
                return key
            except MasterKeyUnavailable:
                result = "unavailable"
            except SecretDoesNotOpen:
                result = "does_not_open"
                raise
            except MasterKeyRefused:
                result = "refused"
                raise
            finally:
                # The alarms compare these lines with the record of KMS: one per request.
                log.info(
                    "[secrets] kms request",
                    operation=operation,
                    organization_id=str(organization_id),
                    data_key_id=str(data_key_id),
                    workload=get_workload(),
                    result=result,
                    duration_ms=round((time.monotonic() - started) * 1000),
                )
        raise MasterKeyUnavailable()

    async def _attempt(
        self, operation: str, body: dict, check: Callable[[dict], bytes]
    ) -> bytes:
        try:
            async with asyncio.timeout(KMS_REQUEST_SECONDS):
                token = await self._access_token()
                # A client per request, because the migration job runs several event
                # loops. The slow part of a client is its TLS context, which is shared.
                async with httpx.AsyncClient(
                    transport=self._transport,
                    timeout=KMS_REQUEST_SECONDS,
                    verify=_tls_context(),
                    # The key and the token go to the KMS address only.
                    follow_redirects=False,
                ) as client:
                    response = await client.post(
                        f"{_KMS_URL}/{self.name}:{operation}",
                        json=body,
                        headers={"Authorization": f"Bearer {token}"},
                    )
        except (TimeoutError, httpx.TransportError):
            raise MasterKeyUnavailable() from None
        except Exception as error:  # noqa: BLE001 - every other failure is a refusal
            if _is_unavailable_token_error(error):
                raise MasterKeyUnavailable() from None
            log.warning("[secrets] kms request failed", error=type(error).__name__)
            raise MasterKeyRefused() from None

        if _is_unavailable_status(response.status_code):
            raise MasterKeyUnavailable()
        if operation == "decrypt" and _is_invalid_argument(response):
            # What KMS answers for a wrapped key that is damaged or belongs elsewhere.
            # A wrong checksum may give it too, but TLS already protects the request.
            raise SecretDoesNotOpen()
        if response.status_code != 200:
            log.warning("[secrets] kms refused", status=response.status_code)
            raise MasterKeyRefused()
        try:
            return check(response.json())
        except (ValueError, KeyError, TypeError, AttributeError):
            raise MasterKeyRefused() from None


def _is_invalid_argument(response: httpx.Response) -> bool:
    """A disabled key version is a 400 too, with the status `FAILED_PRECONDITION`."""
    if response.status_code != 400:
        return False
    try:
        return response.json()["error"]["status"] == "INVALID_ARGUMENT"
    except (ValueError, KeyError, TypeError):
        return False


def _unwrapped_key(answer: dict) -> bytes:
    key = _decode(answer["plaintext"])
    if str(answer["plaintextCrc32c"]) != _crc32c(key):
        raise MasterKeyRefused()
    return key


def _encode(value: bytes) -> str:
    return base64.b64encode(value).decode()


def _decode(value: str) -> bytes:
    try:
        return base64.b64decode(value, validate=True)
    except binascii.Error:
        raise MasterKeyRefused() from None
