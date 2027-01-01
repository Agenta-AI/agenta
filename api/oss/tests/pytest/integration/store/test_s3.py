"""Run against a disposable S3 deployment with AGENTA_STORE_* configured."""

import os

import pytest
from oss.src.core.store.storage import ObjectStore
from oss.src.utils.env import env
from oss.tests.pytest.integration.store.contract import FileStoreContract


@pytest.fixture
def bucket():
    return env.store.bucket


@pytest.fixture
def file_store():
    if os.environ.get("AGENTA_TEST_STORE") != "1":
        pytest.skip("Set AGENTA_TEST_STORE=1 to test a disposable bucket")
    store = ObjectStore(
        endpoint_url=env.store.endpoint_url,
        access_key=env.store.access_key,
        secret_key=env.store.secret_key,
        region=env.store.region,
    )
    if not store.enabled:
        pytest.fail("S3 credentials are not configured")
    return store


@pytest.mark.integration
class TestS3FileStore(FileStoreContract):
    pass
