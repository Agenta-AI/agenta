from unittest.mock import AsyncMock
from types import SimpleNamespace

import pytest
from miniopy_async.error import S3Error

from oss.src.core.mounts.types import MountStorageUnavailable
from oss.src.core.store.storage import ObjectStore


@pytest.mark.asyncio
async def test_conditional_put_sends_precondition_and_never_falls_back():
    store = ObjectStore(endpoint_url=None, access_key=None, secret_key=None)
    put = AsyncMock()
    store._client = lambda: SimpleNamespace(_put_object=put)
    assert await store.put_object_if_absent(bucket="bucket", key="file", body=b"seed")
    put.assert_awaited_once_with("bucket", "file", b"seed", {"If-None-Match": "*"})

    put.side_effect = S3Error("PreconditionFailed", "exists", "file", None, None, None)
    assert not await store.put_object_if_absent(
        bucket="bucket", key="file", body=b"seed"
    )

    put.side_effect = S3Error("AccessDenied", "denied", "file", None, None, None)
    with pytest.raises(S3Error):
        await store.put_object_if_absent(bucket="bucket", key="file", body=b"seed")


@pytest.mark.asyncio
async def test_conditional_put_maps_a_missing_bucket_to_storage_unavailable():
    # The sibling store paths already map NoSuchBucket; a raw S3Error here was a 500.
    store = ObjectStore(endpoint_url=None, access_key=None, secret_key=None)
    put = AsyncMock(
        side_effect=S3Error("NoSuchBucket", "gone", "file", None, None, None)
    )
    store._client = lambda: SimpleNamespace(_put_object=put)
    with pytest.raises(MountStorageUnavailable):
        await store.put_object_if_absent(bucket="bucket", key="file", body=b"seed")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "listing", ["list_objects_v2", "list_objects_page", "list_objects_shallow"]
)
async def test_listing_maps_a_missing_bucket_to_storage_unavailable(listing):
    async def list_objects(bucket, **options):
        raise S3Error("NoSuchBucket", "gone", "file", None, None, None)
        yield

    store = ObjectStore(endpoint_url=None, access_key=None, secret_key=None)
    store._client = lambda: SimpleNamespace(list_objects=list_objects)
    with pytest.raises(MountStorageUnavailable):
        await getattr(store, listing)(bucket="bucket", prefix="mounts/")
