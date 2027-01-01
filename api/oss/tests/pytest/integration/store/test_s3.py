"""Run against a disposable S3 deployment with AGENTA_STORE_* configured."""

import os

import pytest

from entrypoints.store import build_object_store
from oss.src.utils.env import env
from oss.tests.pytest.integration.store.contract import FileStoreContract


@pytest.fixture
def bucket():
    return env.store.bucket


@pytest.fixture
def file_store():
    if os.environ.get("AGENTA_TEST_STORE") != "1":
        pytest.skip("Set AGENTA_TEST_STORE=1 to test a disposable bucket")
    store = build_object_store()
    if not store.enabled:
        pytest.fail("S3 credentials are not configured")
    return store


@pytest.mark.integration
class TestS3FileStore(FileStoreContract):
    pass
