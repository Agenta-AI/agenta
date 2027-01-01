from unittest.mock import AsyncMock, Mock, patch

import pytest

from entrypoints import session_attachments, session_child_updates
from entrypoints.store import build_object_store
from oss.src.core.mounts.types import MountStorageUnavailable
from oss.src.utils.env import env

from unit.test_mounts_file_ops import FakeMountStorage, _make_mount, _StubDAO


def test_store_configuration(monkeypatch):
    settings = {
        "endpoint_url": "https://store.example",
        "access_key": "access",
        "secret_key": "secret",
        "region": "eu-central-1",
        "sts_endpoint_url": "https://sts.example",
        "signing_key": "signing",
    }
    for key, value in settings.items():
        monkeypatch.setattr(env.store, key, value)
    with patch("entrypoints.store.ObjectStore") as constructor:
        assert build_object_store() is constructor.return_value
        constructor.assert_called_once_with(**settings)


@pytest.mark.asyncio
@pytest.mark.parametrize("worker", [session_attachments, session_child_updates])
async def test_worker_files_without_signing(worker, monkeypatch):
    mount = _make_mount()
    store = FakeMountStorage()
    store.sign_temp_credentials = AsyncMock()
    monkeypatch.setattr(env.store, "bucket", "test-bucket")
    monkeypatch.setattr(env.store, "namespace", "test-namespace")
    monkeypatch.setattr(worker, "build_object_store", lambda: store)
    monkeypatch.setattr(worker, "MountsDAO", lambda engine: _StubDAO(mount))
    monkeypatch.setattr(worker, "get_transactions_engine", Mock())
    monkeypatch.setattr(worker, "get_lock_engine", Mock())
    if worker is session_attachments:
        service = worker.build_session_attachments_service(
            workflows_service=Mock()
        )._original_store
    else:
        monkeypatch.setattr(worker, "get_analytics_engine", Mock())
        monkeypatch.setattr(worker, "get_access_service", Mock())
        service = worker.build_session_child_updates_service()._result_files

    target = {"project_id": mount.project_id, "mount_id": mount.id}
    await service.write_file(**target, path="file", content=b"bytes")
    assert (
        await store.get_object(
            bucket="test-bucket", key=f"test-namespace/{mount.storage_prefix}/file"
        )
        == b"bytes"
    )
    with pytest.raises(MountStorageUnavailable):
        await service.sign_mount_credentials(**target)
    store.sign_temp_credentials.assert_not_awaited()
