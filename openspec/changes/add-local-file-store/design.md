## Context

At 14e97edeeb, api/oss/src/core/mounts/service.py:463 builds keys from the deployment namespace and mount prefix. The service lists a folder and an exact key separately during deletion (1999-2018). For example, deleting the folder reports/ must preserve reports-old/. The same store signs temporary credentials (1147). The attachment service writes originals, reads them and removes failed uploads through the mount service (api/oss/src/core/sessions/attachments/service.py:129,197,259).

S3 supports bounded reads, exclusive page cursors and conditional writes (api/oss/src/core/store/storage.py:600,531,659). AGE-4833 separates file operations from credentials. Local storage implements only those file operations.

## Goals / Non-Goals

Keep managed data on one machine across restarts. Accept a trusted storage root through Python injection only. Leave startup, user folders, installers, migrations, runtime execution and filesystem mounts unchanged.

## Decisions

| Layout | Large files and concurrency | Recovery, backup and maintenance |
| --- | --- | --- |
| **Regular files with a private SQLite index** | Read bytes directly. SQLite coordinates independent processes and orders keys. Writes serialize across the root. | Publish a complete file by committing its index entry. Reclaim unreferenced content files on reopen. Stop writers and copy the entire directory for backup. |
| SQLite binary columns | Incremental reads are possible. Large replacements put content through database pages and journaling. | One transaction covers all bytes. Backup is simpler but space reclamation can require database maintenance. |
| Mirror object names as paths | Direct reads, but a file and descendants cannot coexist. Case folding varies by system. | Directory traversal and cross-process locking require separate safeguards. |

Choose regular files to keep large content outside the database and retain literal key ordering. SQLite here is a private index, independent of application database selection.

| Interface field | Role and lifetime |
| --- | --- |
| root | Private storage root supplied once to LocalFileStore. No public setting. |
| bucket, key, prefix | Per-call routing, stored as literal data. No path interpolation. |
| body | Per-call bytes. |
| if_match, if_none_match_any | Per-call write or delete conditions. An ETag is an opaque version identifier. |
| start_after, max_keys, max_bytes | Per-call cursor and resource limits. |
| size, mtime, etag | Result metadata using the shared types and millisecond timestamps. |

Use the parent protocol and fixture unchanged. Define LocalFileStore in api/oss/src/core/store/local.py. Use `MountsService(mounts_dao=dao, mounts_store=LocalFileStore(root=root), bucket="managed")`. The bucket is a label that separates keys. Credential refusal belongs to the parent service. Keep disk operations off the event loop.

A write takes a SQLite write transaction before checking the current version. Create a fresh random file exclusively, flush and sync it before committing its index entry. Never modify a published file. Readers hold a transaction through the read. Use rollback journaling so a writer commits only after earlier readers finish. Delete retired files after commit. On reopen, take the same write lock before removing unreferenced content files. Leave unrelated entries alone. A failed cleanup cannot reverse a committed operation.

Use indexed key ranges for literal prefixes and pages. Skip descendant ranges for shallow listings. Limit content reads before buffering. The mount service validates caller paths (api/oss/src/core/mounts/service.py:154). Store keys, including traversal strings, drive paths and backslashes, remain literal SQL parameters and never become filesystem paths. The service supplies trailing slashes for folder prefixes. The adapter matches prefixes literally. Keep slash markers distinct. Only allow generated identifiers as content filenames. Refuse links, special files and multiply linked files at storage boundaries, including the index and journal.

| Failure | Shared exception |
| --- | --- |
| Missing key on read or stat | MountFileNotFound |
| Stale condition | StorePreconditionFailed with the current ETag or None |
| Read over limit | StoreObjectTooLarge with the requested limit |
| Missing index in a populated root, unsafe file or disk or SQLite failure | MountStorageUnavailable with a reason that omits paths and keys |

## Risks / Trade-offs

Assume a private storage root and trusted ancestors. Exclude hostile processes with the same operating system identity, network volumes and simultaneous external edits. A long write can delay another writer. Recovery covers process exit, with no claim about hardware failure or sudden power loss. Disk cleanup requires the index. Fail closed if it is missing from a populated store. Ubuntu is the test host. Native macOS and Windows filesystem behavior needs separate verification.

## Migration

No migration or automatic activation. To stop using the adapter, stop injecting it. Switching backends does not transfer data.
