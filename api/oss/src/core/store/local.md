# Local managed files

The API uses the configured S3 backend or leaves storage disabled. To exercise local storage, pass a LocalFileStore to the mount service in Python. Leave the credential signer unset.

```python
store = LocalFileStore(root=root)
mounts = MountsService(mounts_dao=dao, mounts_store=store, bucket="managed")
```

Supply a Path under a trusted, existing parent. Use a new directory or a private directory reserved for this store. On POSIX the process must own the directory and group and other users must have no access. Protect the parent and its ancestors from renames and link substitution. On Windows the caller must restrict access to the application account. No other program should edit this directory. The adapter assumes a local filesystem with SQLite locking. It cannot protect against a process with the same access replacing files during a call.

## What survives a restart

Each write creates an immutable content file named with a random version identifier. The private SQLite index maps a bucket and a literal object key to that file. Keys never determine operating system paths. The index also holds the size and modification time. The mount service keeps its existing path checks.

A writer checks conditions under a SQLite write lock, syncs the new content and commits the new mapping. Readers hold a transaction until they finish reading. A competing writer can time out while the lock is held. Four dedicated threads serve up to 32 running and queued operations per process. Each authenticated project can use up to 24 slots. Calls without a request context share one such allowance. Additional calls wait up to five seconds for capacity. Prefix cleanup waits for a slot without that deadline because session metadata may already be gone. A disk error or cancellation can still prevent cleanup. The mount service can skip ignore rules when reads fail. A version identifier changes even when a replacement has the same bytes. Each operation has its own transaction. Separate listing pages can observe intervening writes.

Reopening after a process exits recovers the committed index and removes unreferenced generated files. Opening scans the storage root synchronously. Construct the store before serving requests. Back up or restore the entire directory with all clients stopped. Keep the index and contents together. There is no version history, automatic migration, or guarantee against power loss, disk failure or manual edits.

## Verification

Run the disk tests from the API directory with the API dependencies installed.

```sh
python -m pytest -o addopts= --confcutdir=oss/tests/pytest/integration/store -q oss/tests/pytest/integration/store/test_local.py
```

The tests use disposable roots, real services and in-memory records for mount and attachment metadata. They need no running S3 server or filesystem mount. Ubuntu tests include Windows-style keys and distinct Unicode spellings. Native macOS and Windows checks remain outstanding, including permissions, links, locking and deletion of open files.
