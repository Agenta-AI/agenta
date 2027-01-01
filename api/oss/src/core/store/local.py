"""Private, single-machine storage for managed objects. See local.md."""

import asyncio
import os
import re
import sqlite3
import stat
from contextlib import closing, contextmanager, suppress
from pathlib import Path
from time import time_ns
from uuid import uuid4

from oss.src.core.mounts.types import MountFileNotFound, MountStorageUnavailable
from oss.src.core.store.dtos import StoreObject, StorePutResult
from oss.src.core.store.types import StoreObjectTooLarge, StorePreconditionFailed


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
            with closing(sqlite3.connect(self.index)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA trusted_schema=OFF")
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
        except (sqlite3.Error, OSError) as exc:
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
                raise StoreObjectTooLarge(max_bytes)
            path = self._content(item.etag)
            _check_file(path)
            with path.open("rb") as stream:
                data = stream.read(item.size + 1)
            if len(data) != item.size:
                raise MountStorageUnavailable("Local file size mismatch.")
            return data, item.etag

    async def stat_object(self, *, bucket: str, key: str) -> StoreObject:
        return await asyncio.to_thread(self._read, bucket, key, None, True)

    async def get_object_with_etag(
        self, *, bucket: str, key: str, max_bytes: int | None = None
    ) -> tuple[bytes, str]:
        return await asyncio.to_thread(self._read, bucket, key, max_bytes, False)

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
        return await asyncio.to_thread(self._list, bucket, prefix)

    async def list_objects_page(
        self,
        *,
        bucket: str,
        prefix: str,
        start_after: str | None = None,
        max_keys: int = 500,
    ) -> tuple[list[StoreObject], bool]:
        limit = max(0, max_keys)
        items = await asyncio.to_thread(
            self._list, bucket, prefix, start_after, limit + 1
        )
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
                    lower = directory[:-1] + "0"  # Next code point after slash.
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
        return await asyncio.to_thread(self._shallow, bucket, prefix, max_keys)

    def _mutate(
        self,
        bucket,
        keys,
        *,
        body=None,
        if_match=None,
        if_none_match_any=False,
        prefix=None,
    ):
        retired = []
        with self._transaction(write=True) as db:
            if prefix is not None:
                keys = [row["key"] for row in self._rows(db, bucket, prefix)]
            for key in keys:
                row = db.execute(
                    "SELECT etag FROM objects WHERE bucket=? AND key=?", (bucket, key)
                ).fetchone()
                current = row["etag"] if row else None
                if (if_none_match_any and row) or (
                    if_match is not None
                    and current != if_match.strip().removeprefix("W/").strip('"')
                ):
                    raise StorePreconditionFailed(current)
                if current:
                    path = self._content(current)
                    _check_file(path)
                    retired.append(path)
                if body is None:
                    db.execute(
                        "DELETE FROM objects WHERE bucket=? AND key=?", (bucket, key)
                    )
                else:
                    etag = uuid4().hex
                    with self._content(etag).open("xb") as stream:
                        stream.write(body)
                        stream.flush()
                        os.fsync(stream.fileno())
                    db.execute(
                        "INSERT OR REPLACE INTO objects VALUES(?,?,?,?,?)",
                        (bucket, key, etag, len(body), time_ns() // 1000000),
                    )
        # A cleanup error cannot undo a committed write. Reopen retries cleanup.
        for path in retired:
            with suppress(OSError):
                path.unlink()
        if body is not None:
            return StorePutResult(size=len(body), etag=etag)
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
        return await asyncio.to_thread(
            self._mutate,
            bucket,
            [key],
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
        return await asyncio.to_thread(self._mutate, bucket, [key], if_match=if_match)

    async def delete_keys(self, *, bucket: str, keys: list[str]) -> int:
        return await asyncio.to_thread(self._mutate, bucket, keys)

    async def delete_prefix(self, *, bucket: str, prefix: str) -> int:
        return await asyncio.to_thread(self._mutate, bucket, [], prefix=prefix)
