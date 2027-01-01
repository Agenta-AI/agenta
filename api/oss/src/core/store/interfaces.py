from typing import Protocol

from miniopy_async.credentials import Credentials

from oss.src.core.store.dtos import StoreObject, StorePutResult


class FileStore(Protocol):
    """File operations on literal bucket keys. Folder prefixes end in a slash."""

    async def list_objects_v2(
        self,
        *,
        bucket: str,
        prefix: str,
    ) -> list[StoreObject]: ...

    async def list_objects_page(
        self,
        *,
        bucket: str,
        prefix: str,
        start_after: str | None = None,
        max_keys: int = 500,
    ) -> tuple[list[StoreObject], bool]: ...

    async def list_objects_shallow(
        self,
        *,
        bucket: str,
        prefix: str,
        max_keys: int | None = None,
    ) -> tuple[list[StoreObject], list[str]]: ...

    async def get_object(
        self,
        *,
        bucket: str,
        key: str,
    ) -> bytes: ...

    async def get_object_with_etag(
        self,
        *,
        bucket: str,
        key: str,
        max_bytes: int | None = None,
    ) -> tuple[bytes, str | None]: ...

    async def stat_object(
        self,
        *,
        bucket: str,
        key: str,
    ) -> StoreObject: ...

    async def put_object(
        self,
        *,
        bucket: str,
        key: str,
        body: bytes,
        if_match: str | None = None,
        if_none_match_any: bool = False,
    ) -> StorePutResult: ...

    async def delete_object_if_match(
        self,
        *,
        bucket: str,
        key: str,
        if_match: str,
    ) -> int: ...

    async def put_object_if_absent(
        self, *, bucket: str, key: str, body: bytes
    ) -> bool: ...

    async def delete_keys(
        self,
        *,
        bucket: str,
        keys: list[str],
    ) -> int: ...

    async def delete_prefix(
        self,
        *,
        bucket: str,
        prefix: str,
    ) -> int: ...


class StoreCredentialSigner(Protocol):
    @property
    def endpoint_url(self) -> str | None: ...

    @property
    def region(self) -> str: ...

    async def sign_temp_credentials(
        self,
        *,
        bucket: str,
        prefix: str,
        duration_seconds: int = 900,
        read_only: bool = False,
    ) -> Credentials: ...
