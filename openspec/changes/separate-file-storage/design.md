## Context

The API creates an ObjectStore in api/entrypoints/routers.py:1286. It checks the bucket and credentials before startup work at line 481, creates the bucket at line 414 and applies version retention at line 433. Workers repeat construction in api/entrypoints/session_attachments.py:34 and api/entrypoints/session_child_updates.py:127.

In api/oss/src/core/mounts/service.py:444 the same dependency handles attachment bytes (807), credential signing (1147), listing (1542) and conditional updates (1938). The key at line 461 uses the deployment namespace and the stored mount prefix. Moving a mount between projects leaves its files in place.

## Goals / Non-Goals

Allow file operations without signing. Preserve metadata access, routes, permissions, storage paths and defaults. Exclude local storage, installation, migrations and runner changes.

## Decisions

| Choice | Trade-off |
| --- | --- |
| **Use structural Python protocols FileStore and StoreCredentialSigner. Pass the same S3 object to both where signing is needed.** | Keeps existing methods and allows a file-only implementation. Callers must explicitly provide signing. |
| Wrap every S3 operation | Hides existing method names but duplicates forwarding and error handling. |
| **Use one build_object_store factory in api/entrypoints/store.py** | Workers share configuration. The API still owns bucket setup and retention. |
| Construct inside the service | Saves wiring but gives file code access to operator secrets. |

FileStore and StoreCredentialSigner in api/oss/src/core/store/interfaces.py separate signing from files. FileStore keeps the public async signatures from api/oss/src/core/store/storage.py:513-787. The service supplies routing (bucket, key, keys and prefix), data (body), limits (max_bytes and max_keys), cursor (start_after) and write conditions (if_match and if_none_match_any). The store returns bytes, counts, creation status, page continuation and StoreObject or StorePutResult metadata. An ETag is an opaque value returned without quotes. if_match compares it with the current object. It cannot select a retained S3 version.

Only the optional credential_signer dependency exposes endpoint_url and region and signs for a bucket and prefix with the requested duration_seconds and read_only policy. The operator owns endpoint, region, credentials, signing key and token service configuration. Startup alone controls bucket setup and retention.

## Risks / Trade-offs

S3 checks the current ETag before a separate delete by key (storage.py:715). A concurrent update can intervene. Bulk delete counts requested keys (759). Keep both behaviors. Use literal relative keys, never interpret them as host paths. Folder operations use a trailing slash. Exact lookups can also list by a partial prefix (service.py:2007). SeaweedFS 4.47 rejects a folder marker beside an existing file of the same name. The shared suite excludes that combination. Local path safety belongs to the filesystem implementation.

## Migration

No configuration or data migration. Revert the wiring and protocols together to roll back.
