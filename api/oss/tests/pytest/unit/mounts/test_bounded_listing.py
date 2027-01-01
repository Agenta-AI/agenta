"""Bounded listing and reads for the agent export preview: `list_objects_shallow(max_keys)`,
`MountsService.list_shallow_entries`, `list_tree_bounded` and `read_file_bytes(max_bytes)`."""

from types import SimpleNamespace

import pytest

from oss.src.core.mounts.service import MountsService
from oss.src.core.store.storage import ObjectStore
from oss.src.core.store.types import StoreObjectTooLarge

from unit.test_mounts_file_ops import (
    _BUCKET,
    FakeMountStorage,
    _make_mount,
    _StubDAO,
)


class _CountingClient:
    """A store client whose one-level listing yields `count` objects lazily and counts
    how many the caller pulled."""

    def __init__(self, prefix: str, *, files: int, folders: int = 0, marker=True):
        self.prefix = prefix
        self.files = files
        self.folders = folders
        self.marker = marker
        self.pulled = 0

    async def list_objects(self, bucket, prefix, recursive):
        assert recursive is False
        if self.marker:
            self.pulled += 1
            yield SimpleNamespace(object_name=prefix, is_dir=True, size=0)
        yield None
        for index in range(self.folders):
            self.pulled += 1
            yield SimpleNamespace(
                object_name=f"{prefix}dir-{index:05d}/", is_dir=True, size=0
            )
        for index in range(self.files):
            self.pulled += 1
            yield SimpleNamespace(
                object_name=f"{prefix}file-{index:05d}.md", is_dir=False, size=3
            )


def _store(client) -> ObjectStore:
    store = ObjectStore(endpoint_url="http://store", access_key="k", secret_key="s")
    store._client = lambda: client  # type: ignore[method-assign]
    return store


@pytest.mark.asyncio
class TestShallowListingBound:
    async def test_wide_level_pulls_at_most_max_keys_and_keeps_the_two_tuple(self):
        client = _CountingClient("p/", files=50_000)

        result = await _store(client).list_objects_shallow(
            bucket=_BUCKET, prefix="p/", max_keys=2001
        )

        files, subdirs = result
        assert isinstance(result, tuple) and len(result) == 2
        assert len(files) + len(subdirs) == 2001
        # The prefix's own marker is skipped and not charged to the budget.
        assert "p/" not in subdirs
        assert client.pulled <= 2001 + 1

    async def test_without_max_keys_the_whole_level_is_listed_as_before(self):
        client = _CountingClient("p/", files=30, folders=2)

        files, subdirs = await _store(client).list_objects_shallow(
            bucket=_BUCKET, prefix="p/"
        )

        assert len(files) == 30
        # Existing callers still see the self-marker and guard against it themselves.
        assert subdirs[0] == "p/" and len(subdirs) == 3

    async def test_zero_max_keys_reads_nothing(self):
        client = _CountingClient("p/", files=5)

        assert await _store(client).list_objects_shallow(
            bucket=_BUCKET, prefix="p/", max_keys=0
        ) == ([], [])
        assert client.pulled == 0


class _CountingFakeStore(FakeMountStorage):
    def __init__(self):
        super().__init__()
        self.calls: list[tuple[str, int]] = []
        self.consumed = 0

    async def list_objects_shallow(self, *, bucket, prefix, max_keys=None):
        files, subdirs = await super().list_objects_shallow(
            bucket=bucket, prefix=prefix, max_keys=max_keys
        )
        self.calls.append((prefix, max_keys))
        self.consumed += len(files) + len(subdirs)
        return files, subdirs


def _service():
    mount = _make_mount()
    store = _CountingFakeStore()
    service = MountsService(
        mounts_dao=_StubDAO(mount), mounts_store=store, bucket=_BUCKET
    )
    return service, store, mount


def _put(service, store, mount, path, body=b"x"):
    key = service._storage_key(mount=mount, path=path)
    store._store.setdefault(_BUCKET, {})[key] = body


@pytest.mark.asyncio
class TestBoundedTree:
    async def test_wide_root_consumes_at_most_budget_plus_one(self):
        service, store, mount = _service()
        for index in range(2_500):
            _put(service, store, mount, f"notes/n-{index:05d}.md")
        for index in range(2_500):
            _put(service, store, mount, f"r-{index:05d}.md")

        tree = await service.list_tree_bounded(
            project_id=mount.project_id,
            mount_id=mount.id,
            max_keys=2000,
            skip_folder=lambda path: False,
        )

        assert tree.is_truncated is True
        assert len(tree.entries) == 2000
        assert store.consumed <= 2000 + 1
        # Every listing asks for exactly one entry more than the budget it has left.
        assert store.calls[0][1] == 2001

    async def test_levels_share_one_budget_breadth_first(self):
        service, store, mount = _service()
        for index in range(3):
            _put(service, store, mount, f"a/{index}.md")
            _put(service, store, mount, f"b/{index}.md")
        _put(service, store, mount, "top.md")

        tree = await service.list_tree_bounded(
            project_id=mount.project_id,
            mount_id=mount.id,
            max_keys=6,
            skip_folder=lambda path: False,
        )

        assert tree.is_truncated is True
        assert [entry.path for entry in tree.entries] == [
            "a",
            "b",
            "top.md",
            "a/0.md",
            "a/1.md",
            "a/2.md",
        ]
        assert [max_keys for _, max_keys in store.calls] == [7, 4, 1]

    async def test_skipped_folders_are_listed_once_and_never_descended(self):
        service, store, mount = _service()
        _put(service, store, mount, ".tools/setup.sh")
        _put(service, store, mount, ".git/HEAD")
        _put(service, store, mount, "guides/tone.md")
        # An empty-folder marker for the root itself must not be listed again.
        store._store[_BUCKET][service._storage_key(mount=mount)] = b""

        tree = await service.list_tree_bounded(
            project_id=mount.project_id,
            mount_id=mount.id,
            max_keys=100,
            skip_folder=lambda path: path in {".tools", ".git"},
        )

        assert tree.is_truncated is False
        assert [(e.path, e.is_folder) for e in tree.entries] == [
            (".git", True),
            (".tools", True),
            ("guides", True),
            ("guides/tone.md", False),
        ]
        listed = [prefix for prefix, _ in store.calls]
        assert not any(".tools" in prefix or ".git" in prefix for prefix in listed)
        assert len(listed) == 2


@pytest.mark.asyncio
class TestShallowEntriesAndBoundedRead:
    async def test_list_shallow_entries_returns_mount_relative_paths(self):
        service, store, mount = _service()
        _put(service, store, mount, "templates/a-1/plugin.json")
        _put(service, store, mount, "templates/a-1/skills/x/SKILL.md")

        level = await service.list_shallow_entries(
            project_id=mount.project_id,
            mount_id=mount.id,
            path="templates/a-1",
            max_keys=2,
        )

        assert [f.path for f in level.files] == ["templates/a-1/plugin.json"]
        assert level.folders == ["templates/a-1/skills"]
        assert store.calls[-1][1] == 2

    async def test_list_shallow_entries_of_a_missing_folder_is_empty(self):
        service, _, mount = _service()

        level = await service.list_shallow_entries(
            project_id=mount.project_id, mount_id=mount.id, path="nope", max_keys=1
        )

        assert level.files == [] and level.folders == []

    async def test_read_file_bytes_forwards_max_bytes(self):
        service, store, mount = _service()
        _put(service, store, mount, "big.md", b"x" * 11)

        with pytest.raises(StoreObjectTooLarge):
            await service.read_file_bytes(
                project_id=mount.project_id,
                mount_id=mount.id,
                path="big.md",
                max_bytes=10,
            )
        assert (
            await service.read_file_bytes(
                project_id=mount.project_id,
                mount_id=mount.id,
                path="big.md",
                max_bytes=11,
            )
            == b"x" * 11
        )
        assert (
            await service.read_file_bytes(
                project_id=mount.project_id, mount_id=mount.id, path="big.md"
            )
            == b"x" * 11
        )


@pytest.mark.asyncio
async def test_page_reads_only_one_extra_entry():
    class Client:
        pulled = 0

        async def list_objects(self, bucket, prefix, recursive, start_after):
            assert recursive and start_after == "p/0"
            for index in range(1, 5):
                self.pulled += 1
                yield SimpleNamespace(object_name=f"{prefix}{index}", size=1)

    client = Client()
    page, more = await _store(client).list_objects_page(
        bucket=_BUCKET, prefix="p/", start_after="p/0", max_keys=2
    )
    assert [obj.key for obj in page] == ["p/1", "p/2"]
    assert more and client.pulled == 3
