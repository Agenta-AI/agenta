"""Private, single-machine storage for managed objects. See local.md."""

import asyncio
import os
import re
import sqlite3
import stat
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager, suppress
from contextvars import copy_context
from pathlib import Path
from threading import Lock
from time import time_ns
from uuid import uuid4

from oss.src.core.mounts.types import MountFileNotFound, MountStorageUnavailable
from oss.src.core.store.dtos import StoreObject, StorePutResult
from oss.src.core.store.types import StoreObjectTooLarge, StorePreconditionFailed
from oss.src.utils.context import AuthContextMissing, get_auth_scope
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# Lock waits must not occupy the API's default executor.
_workers = ThreadPoolExecutor(max_workers=4, thread_name_prefix="local-store")
_TOTAL_LIMIT = 32
_PROJECT_LIMIT = 24  # Matches the concurrent folder counts in MountsService.
_ADMISSION_TIMEOUT = 5.0
_active = Counter()
_lock = Lock()


def _warn(event, **details):
    with suppress(AuthContextMissing):
        scope = get_auth_scope()
        details.update(project_id=str(scope.project_id), user_id=str(scope.user_id))
    log.warning(event, **details)


async def _run(fn, *args, wait_for_cleanup=False, **kwargs):
    project = None
    with suppress(AuthContextMissing):
        project = get_auth_scope().project_id

    def release(_=None):
        with _lock:
            _active[project] -= 1
            if not _active[project]:
                del _active[project]

    loop = asyncio.get_running_loop()
    deadline = loop.time() + _ADMISSION_TIMEOUT
    while True:
        with _lock:
            if _active.total() < _TOTAL_LIMIT and _active[project] < _PROJECT_LIMIT:
                _active[project] += 1
                break
        if not wait_for_cleanup and loop.time() >= deadline:
            _warn("local_storage_refused", operation=fn.__name__, reason="busy")
            raise MountStorageUnavailable("Local storage is busy.")
        await asyncio.sleep(0.02)
    try:
        job = _workers.submit(copy_context().run, fn, *args, **kwargs)
    except RuntimeError as exc:
        release()
        _warn(
            "local_storage_refused",
            operation=fn.__name__,
            reason="executor unavailable",
        )
        raise MountStorageUnavailable("Local storage is unavailable.") from exc
    job.add_done_callback(release)
    return await asyncio.wrap_future(job)


def _remove(path: Path):
    try:
        path.unlink(missing_ok=True)
    except OSError as exc:
        _warn("local_storage_cleanup_failed", errno=exc.errno)


def _check_file(path: Path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise MountStorageUnavailable("Unsafe local storage file.")


def _upper(prefix: str) -> str | None:
    """Exclusive upper bound for a literal prefix in SQLite binary order."""
    for i in reversed(range(len(prefix))):
        point = ord(prefix[i])
        if point < 0x10FFFF:
            return prefix[:i] + chr(0xE000 if point == 0xD7FF else point + 1)
    return None


class LocalFileStore:
    def __init__(self, *, root: Path):
        self.root = root.absolute()
        self.index = self.root / "index.sqlite"
        with self._transaction(write=True, initialize=True) as db:
            if not db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='objects'"
            ).fetchone() and any(self.root.glob("*.blob")):
                raise MountStorageUnavailable("Local storage index is missing.")
            db.execute("""CREATE TABLE IF NOT EXISTS objects (
                bucket TEXT, key TEXT, etag TEXT UNIQUE, size INTEGER, mtime INTEGER,
                PRIMARY KEY(bucket, key))""")
            for path in self.root.glob("*.blob"):
                if not re.fullmatch(r"[a-f0-9]{32}\.blob", path.name):
                    continue
                try:
                    _check_file(path)
                except FileNotFoundError:
                    continue
                if not db.execute(
                    "SELECT 1 FROM objects WHERE etag=?", (path.stem,)
                ).fetchone():
                    with suppress(FileNotFoundError):
                        path.unlink()

    @contextmanager
    def _transaction(self, *, write=False, initialize=False):
        operation = "initialize" if initialize else "write" if write else "read"
        try:
            if initialize:
                self.root.mkdir(mode=0o700, exist_ok=True)
            info = self.root.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_reparse_tag", 0):
                raise MountStorageUnavailable("Unsafe local storage root.")
            if os.name == "posix" and (
                info.st_uid != os.geteuid() or info.st_mode & 0o077
            ):
                raise MountStorageUnavailable("Local storage root must be private.")
            for suffix in ("-journal", "-wal", "-shm"):
                with suppress(FileNotFoundError):
                    _check_file(self.index.with_name(self.index.name + suffix))
            try:
                _check_file(self.index)
            except FileNotFoundError:
                if not initialize or any(self.root.iterdir()):
                    raise MountStorageUnavailable(
                        "Local storage index is missing."
                    ) from None
                self.index.touch(mode=0o600, exist_ok=False)
            with closing(sqlite3.connect(self.index)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA trusted_schema=OFF")
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
        except MountStorageUnavailable as exc:
            _warn("local_storage_refused", operation=operation, reason=exc.message)
            raise
        except (sqlite3.Error, OSError) as exc:
            _warn(
                "local_storage_refused", operation=operation, reason=type(exc).__name__
            )
            raise MountStorageUnavailable("Local storage operation failed.") from exc

    def _content(self, etag: str) -> Path:
        if not re.fullmatch("[a-f0-9]{32}", etag):
            raise MountStorageUnavailable("Invalid local storage version.")
        return self.root / f"{etag}.blob"

    def _read(self, bucket, key, max_bytes, metadata_only):
        with self._transaction() as db:
            row = db.execute(
                "SELECT key,size,mtime,etag FROM objects WHERE bucket=? AND key=?",
                (bucket, key),
            ).fetchone()
            if row is None:
                raise MountFileNotFound()
            item = StoreObject(**row)
            if metadata_only:
                return item
            if max_bytes is not None and item.size > max_bytes:
                _warn("local_storage_refused", operation="read", reason="read_limit")
                raise StoreObjectTooLarge(max_bytes)
            path = self._content(item.etag)
            _check_file(path)
            with path.open("rb") as stream:
                data = stream.read(item.size + 1)
            if len(data) != item.size:
                raise MountStorageUnavailable("Local file size mismatch.")
            return data, item.etag

    async def stat_object(self, *, bucket: str, key: str) -> StoreObject:
        return await _run(self._read, bucket, key, None, True)

    async def get_object_with_etag(
        self, *, bucket: str, key: str, max_bytes: int | None = None
    ) -> tuple[bytes, str]:
        return await _run(self._read, bucket, key, max_bytes, False)

    async def get_object(self, *, bucket: str, key: str) -> bytes:
        return (await self.get_object_with_etag(bucket=bucket, key=key))[0]

    def _rows(self, db, bucket, prefix, start_after=None, limit=None):
        sql = "SELECT key,size,mtime,etag FROM objects WHERE bucket=? AND key>=?"
        args = [bucket, prefix]
        upper = _upper(prefix)
        if upper is not None:
            sql += " AND key<?"
            args.append(upper)
        if start_after is not None:
            sql += " AND key>?"
            args.append(start_after)
        sql += " ORDER BY key"
        if limit is not None:
            sql += " LIMIT ?"
            args.append(limit)
        return db.execute(sql, args)

    def _list(self, bucket, prefix, start_after=None, limit=None):
        with self._transaction() as db:
            return [
                StoreObject(**row)
                for row in self._rows(db, bucket, prefix, start_after, limit)
            ]

    async def list_objects_v2(self, *, bucket: str, prefix: str) -> list[StoreObject]:
        return await _run(self._list, bucket, prefix)

    async def list_objects_page(
        self,
        *,
        bucket: str,
        prefix: str,
        start_after: str | None = None,
        max_keys: int = 500,
    ) -> tuple[list[StoreObject], bool]:
        limit = max(0, max_keys)
        items = await _run(self._list, bucket, prefix, start_after, limit + 1)
        return items[:limit], len(items) > limit

    def _shallow(self, bucket, prefix, max_keys):
        files, dirs = [], []
        lower = prefix + "\0" if max_keys is not None else prefix
        with self._transaction() as db:
            while max_keys is None or len(files) + len(dirs) < max_keys:
                row = db.execute(
                    "SELECT key,size,mtime,etag FROM objects WHERE bucket=? AND key>=? ORDER BY key LIMIT 1",
                    (bucket, lower),
                ).fetchone()
                if row is None or not row["key"].startswith(prefix):
                    break
                key = row["key"]
                slash = key.find("/", len(prefix))
                if slash >= 0:
                    directory = key[: slash + 1]
                    dirs.append(directory)
                    lower = _upper(directory)
                elif key.endswith("/"):
                    dirs.append(key)
                    lower = key + "\0"
                else:
                    files.append(StoreObject(**row))
                    lower = key + "\0"
        return files, dirs

    async def list_objects_shallow(
        self, *, bucket: str, prefix: str, max_keys: int | None = None
    ) -> tuple[list[StoreObject], list[str]]:
        return await _run(self._shallow, bucket, prefix, max_keys)

    def _previous(self, db, bucket, key, if_match, if_none_match_any=False):
        row = db.execute(
            "SELECT etag FROM objects WHERE bucket=? AND key=?", (bucket, key)
        ).fetchone()
        current = row["etag"] if row else None
        if (if_none_match_any and row) or (
            if_match is not None
            and current != if_match.strip().removeprefix("W/").strip('"')
        ):
            raise StorePreconditionFailed(current)
        if current is None:
            return None
        path = self._content(current)
        _check_file(path)
        return path

    def _put(self, bucket, key, body, if_match, if_none_match_any):
        etag = uuid4().hex
        path = self._content(etag)
        created = False
        try:
            with self._transaction(write=True) as db:
                previous = self._previous(db, bucket, key, if_match, if_none_match_any)
                with os.fdopen(
                    os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb"
                ) as stream:
                    created = True
                    stream.write(body)
                    stream.flush()
                    os.fsync(stream.fileno())
                db.execute(
                    "INSERT OR REPLACE INTO objects VALUES(?,?,?,?,?)",
                    (bucket, key, etag, len(body), time_ns() // 1000000),
                )
        except MountStorageUnavailable:
            if created:
                _remove(path)
            raise
        if previous:
            _remove(previous)
        return StorePutResult(size=len(body), etag=etag)

    def _delete(self, bucket, keys, *, if_match=None, prefix=None):
        retired = []
        with self._transaction(write=True) as db:
            if prefix is not None:
                keys = [row["key"] for row in self._rows(db, bucket, prefix)]
            for key in keys:
                previous = self._previous(db, bucket, key, if_match)
                if previous:
                    retired.append(previous)
                    db.execute(
                        "DELETE FROM objects WHERE bucket=? AND key=?", (bucket, key)
                    )
        for path in retired:
            _remove(path)
        return len(keys)

    async def put_object(
        self,
        *,
        bucket: str,
        key: str,
        body: bytes,
        if_match: str | None = None,
        if_none_match_any: bool = False,
    ) -> StorePutResult:
        return await _run(
            self._put,
            bucket,
            key,
            body=body,
            if_match=if_match,
            if_none_match_any=if_none_match_any,
        )

    async def put_object_if_absent(self, *, bucket: str, key: str, body: bytes) -> bool:
        try:
            await self.put_object(
                bucket=bucket, key=key, body=body, if_none_match_any=True
            )
        except StorePreconditionFailed:
            return False
        return True

    async def delete_object_if_match(
        self, *, bucket: str, key: str, if_match: str
    ) -> int:
        return await _run(self._delete, bucket, [key], if_match=if_match)

    async def delete_keys(self, *, bucket: str, keys: list[str]) -> int:
        return await _run(self._delete, bucket, keys)

    async def delete_prefix(self, *, bucket: str, prefix: str) -> int:
        # Session deletion has already removed the rows needed to retry cleanup.
        return await _run(
            self._delete, bucket, [], prefix=prefix, wait_for_cleanup=True
        )
