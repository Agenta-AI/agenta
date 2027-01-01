import asyncio
import logging
import os
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from oss.src.core.mounts.service import MountsService
from oss.src.core.mounts.types import MountFileNotFound, MountStorageUnavailable
from oss.src.core.sessions.attachments.service import SessionAttachmentsService
from oss.src.core.sessions.attachments.types import AttachmentQuotaExceeded
from oss.src.core.store import local
from oss.src.core.store.local import LocalFileStore
from oss.src.core.store.types import StoreObjectTooLarge, StorePreconditionFailed
from oss.src.utils.context import (
    ApiKeyCredentials,
    AuthContext,
    AuthScope,
    reset_auth_context,
    set_auth_context,
)
from oss.tests.pytest.integration.store.contract import FileStoreContract
from oss.tests.pytest.unit.sessions.test_attachment_state_machine import (
    FakeAttachmentsDAO,
)
from oss.tests.pytest.unit.test_mounts_file_ops import _make_mount


def caller():
    return AuthContext(
        credentials=ApiKeyCredentials(value="private-value"),
        scope=AuthScope(user_id=uuid4(), project_id=uuid4(), organization_id=uuid4()),
    )


@pytest.fixture
def storage_log(caplog, monkeypatch):
    console = logging.getLogger("agenta_console")
    monkeypatch.setattr(console, "propagate", False)
    console.addHandler(caplog.handler)
    try:
        yield caplog
    finally:
        console.removeHandler(caplog.handler)


@pytest.fixture
def bucket():
    return "managed"


@pytest.fixture
def root(tmp_path):
    return tmp_path / "store"


@pytest.fixture
def file_store(root):
    return LocalFileStore(root=root)


@pytest.mark.integration
class TestLocalStore(FileStoreContract):
    async def test_literal_names(self, file_store, root, tmp_path):
        outside = tmp_path / "outside"
        outside.write_bytes(b"safe")
        keys = [
            "../outside",
            str(outside),
            r"C:\outside",
            r"\\server\share",
            "CON",
            "a",
            "A",
            "a/b",
            "ab",
            "%_/x",
            "é",
            "e\u0301",
        ]
        for key in keys:
            await file_store.put_object(bucket="../outside", key=key, body=key.encode())
        reopened = LocalFileStore(root=root)
        for key in keys:
            assert (
                await reopened.get_object(bucket="../outside", key=key) == key.encode()
            )
        assert await reopened.list_objects_v2(bucket="other", prefix="") == []
        assert await reopened.delete_prefix(bucket="../outside", prefix="%_/") == 1
        assert await reopened.delete_prefix(bucket="../outside", prefix="a/") == 1
        remaining = await reopened.list_objects_v2(bucket="../outside", prefix="")
        assert [o.key for o in remaining] == sorted(set(keys) - {"%_/x", "a/b"})
        assert outside.read_bytes() == b"safe"

    async def test_competing_mutations(self, file_store, root, bucket):
        other = LocalFileStore(root=root)
        target = {"bucket": bucket, "key": "file"}
        first = await file_store.put_object(**target, body=b"old")
        results = await asyncio.gather(
            file_store.put_object(**target, body=b"new", if_match=first.etag),
            other.delete_object_if_match(**target, if_match=first.etag),
            return_exceptions=True,
        )
        if results[1] == 1:
            assert isinstance(results[0], StorePreconditionFailed)
            assert results[0].current_etag is None
            with pytest.raises(MountFileNotFound):
                await other.get_object(**target)
        else:
            assert isinstance(results[1], StorePreconditionFailed)
            assert results[1].current_etag == results[0].etag
            assert await other.get_object(**target) == b"new"

    async def test_interrupted_write(self, file_store, root, bucket):
        target = {"bucket": bucket, "key": "file"}
        old = await file_store.put_object(**target, body=b"old")
        before = set(root.iterdir())
        code = """
import asyncio, os, sys
from pathlib import Path
from oss.src.core.store import local
from oss.src.core.store.local import LocalFileStore
store = LocalFileStore(root=Path(sys.argv[1]))
os.fsync = lambda fd: os._exit(17)
asyncio.run(store.put_object(bucket=sys.argv[2], key='file', body=b'partial'))
"""
        result = await asyncio.to_thread(
            subprocess.run, [sys.executable, "-c", code, str(root), bucket], timeout=45
        )
        assert result.returncode == 17
        assert set(root.iterdir()) > before
        reopened = LocalFileStore(root=root)
        assert await reopened.get_object_with_etag(**target) == (b"old", old.etag)
        assert set(root.iterdir()) == before

    @pytest.mark.parametrize("kind", ["symlink", "hardlink"])
    async def test_linked_content(self, file_store, root, tmp_path, bucket, kind):
        target = {"bucket": bucket, "key": "a"}
        await file_store.put_object(**target, body=b"data")
        (content,) = root.glob("*.blob")
        outside = tmp_path / "outside"
        outside.write_bytes(b"safe")
        content.unlink()
        if kind == "symlink":
            content.symlink_to(outside)
        else:
            content.hardlink_to(outside)
        with pytest.raises(MountStorageUnavailable):
            await file_store.get_object(**target)
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)
        assert outside.read_bytes() == b"safe"

    async def test_storage_links(self, root, tmp_path):
        root.symlink_to(tmp_path, target_is_directory=True)
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)
        root.unlink()
        outside = tmp_path / "outside"
        with sqlite3.connect(outside) as db:
            db.execute("CREATE TABLE unrelated (id INTEGER)")
        db.close()
        before = outside.read_bytes()
        root.mkdir(mode=0o700)
        index = root / "index.sqlite"
        index.symlink_to(outside)
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)
        assert outside.read_bytes() == before
        index.unlink()
        LocalFileStore(root=root)
        for name in (
            "index.sqlite-journal",
            "index.sqlite-wal",
            "index.sqlite-shm",
        ):
            link = root / name
            link.symlink_to(outside)
            with pytest.raises(MountStorageUnavailable):
                LocalFileStore(root=root)
            link.unlink()
        assert outside.read_bytes() == before

    async def test_missing_index(self, root, file_store, bucket):
        await file_store.put_object(bucket=bucket, key="x", body=b"old")
        (root / "index.sqlite").unlink()
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)
        (content,) = root.glob("*.blob")
        assert content.read_bytes() == b"old"

    async def test_bounded_read(self, file_store, bucket, monkeypatch, storage_log):
        target = {"bucket": bucket, "key": "large-private-note"}
        await file_store.put_object(**target, body=b"x" * 1000000)

        def unexpected(*args, **kwargs):
            pytest.fail("oversized content opened")

        monkeypatch.setattr(Path, "open", unexpected)
        with pytest.raises(StoreObjectTooLarge):
            await file_store.get_object_with_etag(**target, max_bytes=8)

        assert "local_storage_refused" in storage_log.text
        assert "read_limit" in storage_log.text
        assert target["key"] not in storage_log.text
        assert "xxxxxxxx" not in storage_log.text

    @pytest.mark.parametrize("changed", [b"short", b"unexpected extension"])
    async def test_inconsistent_size(
        self, root, bucket, file_store, storage_log, changed
    ):
        target = {"bucket": bucket, "key": "private-note"}
        await file_store.put_object(**target, body=b"original")
        (content,) = root.glob("*.blob")
        content.write_bytes(changed)
        with pytest.raises(MountStorageUnavailable):
            await file_store.get_object_with_etag(**target, max_bytes=8)
        assert "local_storage_refused" in storage_log.text
        assert target["key"] not in storage_log.text
        assert changed.decode() not in storage_log.text

    async def test_services(self, root, bucket):
        mount = _make_mount()
        dao = AsyncMock()
        dao.fetch_mount.return_value = dao.upsert_mount.return_value = mount

        def service():
            return MountsService(
                mounts_dao=dao,
                mounts_store=LocalFileStore(root=root),
                bucket=bucket,
                namespace="private",
            )

        mounts = service()
        scope = {"project_id": mount.project_id, "mount_id": mount.id}
        await mounts.write_file(**scope, path="note", content=b"one")
        assert await service().read_file_bytes(**scope, path="note") == b"one"
        assert [f.path for f in (await mounts.list_files(**scope)).files] == ["note"]
        await mounts.delete_path(**scope, path="note")
        with pytest.raises(MountStorageUnavailable):
            await mounts.sign_mount_credentials(**scope)
        rows = FakeAttachmentsDAO()

        def attachments():
            return SessionAttachmentsService(
                attachments_dao=rows, original_store=service()
            )

        session = {"project_id": mount.project_id, "session_id": str(uuid4())}
        upload = dict(
            **session,
            user_id=uuid4(),
            filename="note.txt",
            declared_media_type="text/plain",
            data=b"hello",
        )
        rows.reject_mark_ready_for_quota = True
        with pytest.raises(AttachmentQuotaExceeded):
            await attachments().create_attachment(**upload, idempotency_key="failed")
        assert not list(root.glob("*.blob"))
        rows.reject_mark_ready_for_quota = False
        item = await attachments().create_attachment(**upload, idempotency_key="ok")
        assert (
            await attachments().fetch_attachment_content(
                **session, attachment_id=item.id
            )
        ).data == b"hello"

    async def test_shallow_skips_entire_subtree(self, file_store, bucket):
        for key in ["a/", "a/" + chr(0x10FFFF) + "x", "a0"]:
            await file_store.put_object(bucket=bucket, key=key, body=b"x")
        files, dirs = await file_store.list_objects_shallow(
            bucket=bucket, prefix="", max_keys=3
        )
        assert dirs == ["a/"]
        assert [f.key for f in files] == ["a0"]

    async def test_empty_index_preserves_content(self, root, file_store, bucket):
        await file_store.put_object(bucket=bucket, key="x", body=b"old")
        (root / "index.sqlite").write_bytes(b"")
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)
        (content,) = root.glob("*.blob")
        assert content.read_bytes() == b"old"

    @pytest.mark.skipif(os.name != "posix", reason="POSIX permissions")
    async def test_private_root(
        self, root, file_store, bucket, monkeypatch, storage_log
    ):
        root.chmod(0o755)
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)
        with pytest.raises(MountStorageUnavailable):
            await file_store.put_object(
                bucket=bucket, key="secret-key", body=b"secret-body"
            )
        assert "local_storage_refused" in storage_log.text
        assert not any(
            value in storage_log.text
            for value in (str(root), "secret-key", "secret-body")
        )
        root.chmod(0o700)
        with monkeypatch.context() as patch:
            owner = root.stat().st_uid
            patch.setattr(os, "geteuid", lambda: owner + 1)
            with pytest.raises(MountStorageUnavailable):
                LocalFileStore(root=root)

    @pytest.mark.skipif(os.name != "posix", reason="POSIX FIFO")
    async def test_special_file(self, root, file_store):
        os.mkfifo(root / ("a" * 32 + ".blob"))
        with pytest.raises(MountStorageUnavailable):
            LocalFileStore(root=root)

    async def test_invalid_version(self, root, file_store, bucket, tmp_path):
        outside = tmp_path / "outside.blob"
        outside.write_bytes(b"external")
        await file_store.put_object(bucket=bucket, key="a", body=b"original")
        with sqlite3.connect(root / "index.sqlite") as db:
            db.execute("UPDATE objects SET etag='../outside'")
        db.close()
        with pytest.raises(MountStorageUnavailable):
            await file_store.get_object(bucket=bucket, key="a")

        with pytest.raises(MountStorageUnavailable):
            await file_store.delete_keys(bucket=bucket, keys=["a"])
        assert outside.read_bytes() == b"external"

    async def test_failed_sync_discards_new_file(
        self, file_store, root, bucket, monkeypatch
    ):
        target = {"bucket": bucket, "key": "note"}
        previous = await file_store.put_object(**target, body=b"old")
        before = set(root.iterdir())

        def fail(fd):
            raise OSError("disk full")

        monkeypatch.setattr(os, "fsync", fail)
        with pytest.raises(MountStorageUnavailable):
            await file_store.put_object(**target, body=b"new")
        assert set(root.iterdir()) == before
        assert await file_store.get_object_with_etag(**target) == (
            b"old",
            previous.etag,
        )

    async def test_cleanup_retries_on_reopen(
        self, file_store, root, bucket, monkeypatch, storage_log
    ):
        await file_store.put_object(bucket=bucket, key="note", body=b"old")

        def fail(path, **kwargs):
            raise PermissionError()

        with monkeypatch.context() as patch:
            patch.setattr(Path, "unlink", fail)
            assert await file_store.delete_keys(bucket=bucket, keys=["note"]) == 1
        assert "local_storage_cleanup_failed" in storage_log.text
        assert list(root.glob("*.blob"))
        LocalFileStore(root=root)
        assert not list(root.glob("*.blob"))

    @pytest.mark.skipif(os.name != "posix", reason="POSIX permissions")
    async def test_private_modes(self, file_store, root, bucket):
        await file_store.put_object(bucket=bucket, key="a", body=b"data")
        assert all(path.stat().st_mode & 0o077 == 0 for path in root.iterdir())

    async def test_store_workers_are_bounded(
        self, file_store, bucket, monkeypatch, storage_log
    ):

        monkeypatch.setattr(local, "_ADMISSION_TIMEOUT", 0)
        monkeypatch.setattr(local, "_TOTAL_LIMIT", 0)
        with pytest.raises(MountStorageUnavailable):
            await file_store.list_objects_v2(bucket=bucket, prefix="")
        assert "local_storage_refused" in storage_log.text
        monkeypatch.setattr(local, "_TOTAL_LIMIT", 32)
        assert await file_store.list_objects_v2(bucket=bucket, prefix="") == []

    async def test_project_capacity(self, file_store, bucket, monkeypatch):

        monkeypatch.setattr(local, "_ADMISSION_TIMEOUT", 0)
        monkeypatch.setattr(local, "_PROJECT_LIMIT", 1)
        loop = asyncio.get_running_loop()
        blocked = asyncio.Event()
        release = threading.Event()
        check = local._check_file

        def wait_on_index(path):
            if path.name == "index.sqlite" and not blocked.is_set():
                loop.call_soon_threadsafe(blocked.set)
                assert release.wait(5)
            check(path)

        monkeypatch.setattr(local, "_check_file", wait_on_index)
        first = set_auth_context(caller())
        task = asyncio.create_task(
            file_store.list_objects_v2(bucket=bucket, prefix="one/")
        )
        try:
            await asyncio.wait_for(blocked.wait(), 2)
            with pytest.raises(MountStorageUnavailable):
                await file_store.list_objects_v2(bucket=bucket, prefix="one/")
            second = set_auth_context(caller())
            try:
                assert (
                    await file_store.list_objects_v2(bucket=bucket, prefix="two/") == []
                )
            finally:
                reset_auth_context(second)
        finally:
            release.set()
            reset_auth_context(first)
            await task

    async def test_worker_isolation(self, file_store, bucket, monkeypatch):

        loop = asyncio.get_running_loop()
        blocked = asyncio.Queue()
        release = threading.Event()
        check = local._check_file

        def wait_on_index(path):
            if path.name == "index.sqlite":
                loop.call_soon_threadsafe(blocked.put_nowait, threading.get_ident())
                assert release.wait(10)
            check(path)

        monkeypatch.setattr(local, "_check_file", wait_on_index)
        jobs = [
            asyncio.create_task(file_store.list_objects_v2(bucket=bucket, prefix=""))
            for _ in range(4)
        ]
        try:
            workers = {await asyncio.wait_for(blocked.get(), 5) for _ in jobs}
            assert len(workers) == 4
            queued = asyncio.create_task(
                file_store.list_objects_v2(bucket=bucket, prefix="")
            )
            await asyncio.sleep(0)
            assert local._active.total() == 5
            queued.cancel()
            with pytest.raises(asyncio.CancelledError):
                await queued
            assert local._active.total() == 4
            assert (
                await asyncio.wait_for(asyncio.to_thread(threading.get_ident), 2)
                not in workers
            )
            assert all(
                t.name.startswith("local-store")
                for t in threading.enumerate()
                if t.ident in workers
            )
        finally:
            release.set()
            await asyncio.gather(*jobs)

    async def test_io_error_event(self, file_store, bucket, monkeypatch, storage_log):
        context = caller()
        scope = context.scope
        token = set_auth_context(context)

        def fail(fd):
            raise OSError("private-error")

        monkeypatch.setattr(os, "fsync", fail)
        try:
            with pytest.raises(MountStorageUnavailable):
                await file_store.put_object(
                    bucket=bucket, key="private-key", body=b"private-body"
                )
        finally:
            reset_auth_context(token)
        assert "local_storage_refused" in storage_log.text
        assert "OSError" in storage_log.text
        assert str(scope.project_id) in storage_log.text
        assert str(scope.user_id) in storage_log.text
        assert "private-" not in storage_log.text

    async def test_stopped_executor(self, file_store, bucket, monkeypatch, storage_log):
        def stopped(*args, **kwargs):
            raise RuntimeError()

        monkeypatch.setattr(local._workers, "submit", stopped)
        with pytest.raises(MountStorageUnavailable):
            await file_store.list_objects_v2(bucket=bucket, prefix="")
        assert not local._active
        assert "executor unavailable" in storage_log.text

    async def test_large_ignore_batch(self, file_store, bucket, monkeypatch):
        mounts = MountsService(
            mounts_dao=AsyncMock(), mounts_store=file_store, bucket=bucket
        )
        reads = [(str(i), f"{i}/.gitignore") for i in range(25)]
        for _, key in reads:
            await file_store.put_object(bucket=bucket, key=key, body=b"ignored.txt")
        read = file_store._read

        def slow_read(*args):
            time.sleep(0.15)
            return read(*args)

        monkeypatch.setattr(file_store, "_read", slow_read)
        specs = await mounts._read_gitignore_specs(reads, [])
        assert len(specs) == len(reads)

    async def test_prefix_cleanup_waits_for_capacity(
        self, file_store, bucket, monkeypatch
    ):
        await file_store.put_object(bucket=bucket, key="session/note", body=b"data")
        monkeypatch.setattr(local, "_ADMISSION_TIMEOUT", 0)
        monkeypatch.setattr(local, "_TOTAL_LIMIT", 0)
        cleanup = asyncio.create_task(
            file_store.delete_prefix(bucket=bucket, prefix="session/")
        )
        await asyncio.sleep(0.2)
        monkeypatch.setattr(local, "_TOTAL_LIMIT", 32)
        assert await asyncio.wait_for(cleanup, 2) == 1
