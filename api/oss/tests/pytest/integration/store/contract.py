"""Subclass with file_store and bucket fixtures for an isolated, provisioned store."""

import asyncio
from uuid import uuid4

import pytest

from oss.src.core.mounts.types import MountFileNotFound
from oss.src.core.store.types import StoreObjectTooLarge, StorePreconditionFailed


@pytest.mark.asyncio
class FileStoreContract:
    @pytest.fixture
    async def prefix(self, file_store, bucket):
        prefix = f"contract/{uuid4()}/"
        try:
            yield prefix
        finally:
            await file_store.delete_prefix(bucket=bucket, prefix=prefix)

    async def test_read_and_stat(self, file_store, bucket, prefix):
        key = prefix + "nested/file"
        target = {"bucket": bucket, "key": key}
        for read in (file_store.get_object, file_store.stat_object):
            with pytest.raises(MountFileNotFound):
                await read(**target)
        body = b"\x00\xffabc"
        result = await file_store.put_object(**target, body=body)
        stat = await file_store.stat_object(**target)
        assert stat.key == key
        assert stat.size == result.size == len(body)
        assert stat.etag == result.etag and stat.etag and '"' not in stat.etag
        assert await file_store.get_object(**target) == body
        assert await file_store.get_object_with_etag(**target, max_bytes=len(body)) == (
            body,
            stat.etag,
        )
        with pytest.raises(StoreObjectTooLarge) as error:
            await file_store.get_object_with_etag(**target, max_bytes=len(body) - 1)
        assert error.value.max_bytes == len(body) - 1

    async def test_listing_and_isolation(self, file_store, bucket, prefix):
        keys = [prefix + path for path in ("a/1", "a/2", "ab", "z")]
        for key in reversed(keys):
            await file_store.put_object(bucket=bucket, key=key, body=b"x")
        scope = {"bucket": bucket, "prefix": prefix}
        files, dirs = await file_store.list_objects_shallow(**scope)
        assert sorted(f.key for f in files) == keys[2:]
        assert dirs == [prefix + "a/"]
        files, dirs = await file_store.list_objects_shallow(**scope, max_keys=1)
        assert len(files) + len(dirs) == 1
        page, more = await file_store.list_objects_page(**scope, max_keys=2)
        assert more and [f.key for f in page] == keys[:2]
        page, more = await file_store.list_objects_page(
            **scope, max_keys=2, start_after=page[-1].key
        )
        assert not more and [f.key for f in page] == keys[2:]
        matches = await file_store.list_objects_v2(bucket=bucket, prefix=prefix + "a")
        assert sorted(f.key for f in matches) == keys[:3]
        assert await file_store.delete_prefix(bucket=bucket, prefix=prefix + "a/") == 2
        assert await file_store.delete_keys(bucket=bucket, keys=[keys[-1]]) == 1
        assert [f.key for f in await file_store.list_objects_v2(**scope)] == [keys[2]]

    @pytest.mark.parametrize("use_put_if_absent", [True, False])
    async def test_competing_creates(
        self, file_store, bucket, prefix, use_put_if_absent
    ):
        target = {"bucket": bucket, "key": prefix + "file"}

        async def create(body):
            if use_put_if_absent:
                return await file_store.put_object_if_absent(**target, body=body)
            try:
                await file_store.put_object(**target, body=body, if_none_match_any=True)
            except StorePreconditionFailed:
                return False
            return True

        bodies = [b"one", b"two"]
        results = await asyncio.gather(*(create(body) for body in bodies))
        assert sorted(results) == [False, True]
        assert await file_store.get_object(**target) == bodies[results.index(True)]

    async def test_etag_conditions(self, file_store, bucket, prefix):
        target = {"bucket": bucket, "key": prefix + "file"}
        first = await file_store.put_object(**target, body=b"one")
        second = await file_store.put_object(**target, body=b"two", if_match=first.etag)
        assert first.etag and second.etag and first.etag != second.etag

        async def check_rejected(current):
            with pytest.raises(StorePreconditionFailed) as write:
                await file_store.put_object(
                    **target, body=b"three", if_match=first.etag
                )
            with pytest.raises(StorePreconditionFailed) as delete:
                await file_store.delete_object_if_match(**target, if_match=first.etag)
            assert write.value.current_etag == delete.value.current_etag == current

        await check_rejected(second.etag)
        assert await file_store.get_object(**target) == b"two"
        assert (
            await file_store.delete_object_if_match(**target, if_match=second.etag) == 1
        )
        await check_rejected(None)

    async def test_folder_marker_does_not_consume_limit(
        self, file_store, bucket, prefix
    ):
        await file_store.put_object(bucket=bucket, key=prefix, body=b"")
        await file_store.put_object(bucket=bucket, key=prefix + "file", body=b"x")
        files, folders = await file_store.list_objects_shallow(
            bucket=bucket, prefix=prefix, max_keys=1
        )
        assert [obj.key for obj in files] == [prefix + "file"]
        assert not folders
