from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
from json import dumps
from typing import AsyncIterator, List, Optional, Tuple
from urllib.parse import urlencode, urlparse, urlsplit
from xml.etree import ElementTree

import aiohttp
from miniopy_async import Minio
from miniopy_async.commonconfig import ENABLED, Filter
from miniopy_async.credentials import Credentials
from miniopy_async.lifecycleconfig import (
    LifecycleConfig,
    NoncurrentVersionExpiration,
    Rule,
)
from miniopy_async.versioningconfig import VersioningConfig
from miniopy_async.signer import sign_v4_sts
from miniopy_async.deleteobjects import DeleteObject
from miniopy_async.error import S3Error

from oss.src.core.store import webidentity
from oss.src.core.store.dtos import StoreObject, StorePutResult
from oss.src.core.store.types import StoreObjectTooLarge, StorePreconditionFailed
from oss.src.core.mounts.types import MountFileNotFound, MountStorageUnavailable

# STS responses are SOAP-ish XML under the 2011-06-15 namespace; strip it for tag lookups.
_STS_NS = "{https://sts.amazonaws.com/doc/2011-06-15/}"

# Mirrors the `maxSessionLength: 12h` we configure in the compose SeaweedFS IAM config; the two
# must stay in sync.
_SEAWEEDFS_MAX_SESSION_SECONDS = 43200

# AWS GetFederationToken accepts DurationSeconds in [900, 129600].
_AWS_MAX_FEDERATION_SECONDS = 129600

# Identifies the lifecycle rule we own, so a rewrite replaces ours and leaves an operator's
# other rules alone. Never rename it: an old rule under a stale id would linger forever.
_RETENTION_RULE_ID = "agenta-noncurrent-version-expiration"

_NOT_FOUND_CODES = ("NoSuchKey", "NoSuchObject")


def _normalize_etag(value: Optional[str]) -> Optional[str]:
    """The unquoted etag the API exposes. Stores return it quoted in headers and (usually)
    unquoted in listings; callers may echo either back, so both forms compare equal."""
    if value is None:
        return None
    etag = value.strip()
    if etag.startswith("W/"):
        etag = etag[2:]
    return etag.strip('"') or None


async def _read_bounded(resp, max_bytes: int) -> bytes:
    """Read the body up to `max_bytes`, refusing a larger object before or while reading it."""
    declared = resp.headers.get("Content-Length")
    if declared is not None and declared.isdigit() and int(declared) > max_bytes:
        raise StoreObjectTooLarge(max_bytes)
    # One `read(n)` may return fewer than `n` bytes before EOF, so read until EOF or over limit.
    chunks: List[bytes] = []
    received = 0
    while received <= max_bytes:
        chunk = await resp.content.read(max_bytes + 1 - received)
        if not chunk:
            break
        chunks.append(chunk)
        received += len(chunk)
    if received > max_bytes:
        raise StoreObjectTooLarge(max_bytes)
    return b"".join(chunks)


def _quote_etag(value: str) -> str:
    return f'"{_normalize_etag(value) or ""}"'


def _store_object(obj, key: Optional[str] = None) -> StoreObject:
    last_modified = getattr(obj, "last_modified", None)
    return StoreObject(
        key=key or obj.object_name,
        size=obj.size or 0,
        mtime=int(last_modified.timestamp() * 1000) if last_modified else None,
        etag=_normalize_etag(getattr(obj, "etag", None)),
    )


def _parse_sts_credentials(xml_text: str) -> Credentials:
    """Parse an STS XML response (`AssumeRoleWithWebIdentity`) into a miniopy Credentials.

    Returns the scoped access/secret/session triple plus expiry; raises if the response
    carried no Credentials block (e.g. an STS error document slipped past the status check).

    Fails closed on a missing or unparsable `Expiration`: the runner reads a missing expiry as
    "never expires", so one malformed response would silently disable the reuse bound for the
    lifetime of a pooled environment.
    """
    root = ElementTree.fromstring(xml_text)
    creds_el = root.find(f".//{_STS_NS}Credentials")
    if creds_el is None:
        raise MountStorageUnavailable("STS response carried no credentials.")

    def _text(tag: str) -> Optional[str]:
        el = creds_el.find(f"{_STS_NS}{tag}")
        return el.text if el is not None else None

    raw_exp = _text("Expiration")
    if not raw_exp:
        raise MountStorageUnavailable("STS response carried no credential expiry.")
    try:
        expiration = datetime.fromisoformat(raw_exp.replace("Z", "+00:00"))
    except ValueError as exc:
        raise MountStorageUnavailable(
            "STS response carried an unparsable credential expiry."
        ) from exc

    return Credentials(
        access_key=_text("AccessKeyId"),
        secret_key=_text("SecretAccessKey"),
        session_token=_text("SessionToken"),
        expiration=expiration,
    )


class ObjectStore:
    """Thin S3-compatible adapter (miniopy-async) for durable object-store contents.

    Speaks the raw S3 protocol against any S3-compatible store (SeaweedFS in dev,
    real S3 / R2 / MinIO in prod) — only the endpoint/credentials differ, resolved
    from env at construction. Works whether or not a sandbox is live.
    """

    def __init__(
        self,
        *,
        endpoint_url: Optional[str],
        access_key: Optional[str],
        secret_key: Optional[str],
        region: str = "us-east-1",
        sts_endpoint_url: Optional[str] = None,
        signing_key: Optional[str] = None,
    ):
        self._endpoint_url = endpoint_url
        self._access_key = access_key
        self._secret_key = secret_key
        self._region = region
        self._sts_endpoint_url = sts_endpoint_url
        self._signing_key = signing_key

    @property
    def enabled(self) -> bool:
        return bool(self._access_key and self._secret_key)

    @property
    def endpoint_url(self) -> Optional[str]:
        return self._endpoint_url

    @property
    def region(self) -> str:
        return self._region

    @property
    def is_seaweedfs(self) -> bool:
        # The bundled SeaweedFS store is the only backend that signs credentials through its
        # OIDC IAM (AssumeRoleWithWebIdentity), which requires a SIGNING_KEY. A remote
        # S3-compatible store (AWS, MinIO) has none and uses GetFederationToken instead.
        return bool(self._signing_key)

    def _host_secure(self) -> Tuple[str, bool]:
        # miniopy-async wants a scheme-less host:port plus a `secure` flag. The endpoint is
        # always explicit (SeaweedFS defaults it in env; a remote store must set it).
        parsed = urlparse(self._endpoint_url or "")
        host = parsed.netloc or parsed.path
        secure = parsed.scheme != "http"
        return host, secure

    def _client(self) -> Minio:
        if not self.enabled:
            raise MountStorageUnavailable()
        host, secure = self._host_secure()
        return Minio(
            host,
            access_key=self._access_key,
            secret_key=self._secret_key,
            secure=secure,
            region=self._region,
        )

    async def ensure_bucket(self, *, bucket: str) -> None:
        """Create the store bucket if absent (master key).

        The bucket is not lazily created on first write — an STS/mount write to a missing
        bucket fails (AccessDenied for scoped creds, NoSuchBucket for the master key). Call
        once at startup so signed mounts land in an existing bucket.
        """
        if not self.enabled:
            return
        client = self._client()
        if not await client.bucket_exists(bucket):
            await client.make_bucket(bucket)

    async def ensure_version_retention(
        self,
        *,
        bucket: str,
        retention_days: int,
    ) -> bool:
        """Turn on bucket versioning and expire noncurrent versions after `retention_days`.

        Bundled SeaweedFS only. A remote S3 bucket (cloud) belongs to the operator: enabling
        versioning there changes their storage bill and their lifecycle policy, so we never
        do it from application startup.

        Idempotent and best-effort by design — it reads the current state first and only
        writes what differs, so it can run on every boot. `retention_days <= 0` removes
        our expiration rule but leaves versioning unchanged.
        Returns True when the bucket ends up versioned with our rule applied.
        """
        if not self.enabled or not self.is_seaweedfs:
            return False

        client = self._client()

        if retention_days <= 0:
            config = await client.get_bucket_lifecycle(bucket)
            existing = getattr(config, "rules", None) or []
            rules = [rule for rule in existing if rule.rule_id != _RETENTION_RULE_ID]
            if len(rules) != len(existing):
                if rules:
                    await client.set_bucket_lifecycle(bucket, LifecycleConfig(rules))
                else:
                    await client.delete_bucket_lifecycle(bucket)
            return False

        versioning = await client.get_bucket_versioning(bucket)
        if getattr(versioning, "status", None) != ENABLED:
            await client.set_bucket_versioning(bucket, VersioningConfig(ENABLED))

        if not await self._retention_rule_matches(client, bucket, retention_days):
            await client.set_bucket_lifecycle(
                bucket,
                LifecycleConfig(
                    await self._retention_rules(client, bucket, retention_days)
                ),
            )
        return True

    @staticmethod
    async def _retention_rule_matches(
        client: Minio,
        bucket: str,
        retention_days: int,
    ) -> bool:
        config = await client.get_bucket_lifecycle(bucket)
        for rule in getattr(config, "rules", None) or []:
            if rule.rule_id != _RETENTION_RULE_ID:
                continue
            expiration = rule.noncurrent_version_expiration
            return (
                bool(expiration and expiration.noncurrent_days == retention_days)
                and rule.status == ENABLED
            )
        return False

    @staticmethod
    async def _retention_rules(
        client: Minio,
        bucket: str,
        retention_days: int,
    ) -> List[Rule]:
        """Our retention rule plus any rule an operator added, since PutBucketLifecycle
        replaces the whole configuration rather than merging into it."""
        config = await client.get_bucket_lifecycle(bucket)
        rules = [
            rule
            for rule in (getattr(config, "rules", None) or [])
            if rule.rule_id != _RETENTION_RULE_ID
        ]
        rules.append(
            Rule(
                ENABLED,
                rule_id=_RETENTION_RULE_ID,
                rule_filter=Filter(prefix=""),
                noncurrent_version_expiration=NoncurrentVersionExpiration(
                    noncurrent_days=retention_days
                ),
            )
        )
        return rules

    def _scope_policy(
        self, *, bucket: str, prefix: str, read_only: bool = False
    ) -> str:
        """Inline STS session policy scoping credentials to one mount prefix.

        Three statements, and the split matters:
          - ObjRW: object verbs on `<bucket>/<prefix>/*`. `s3:PutObject` authorizes the whole
            multipart upload flow (CreateMultipartUpload / UploadPart / CompleteMultipartUpload
            are S3 API calls, NOT distinct IAM actions — geesefs uploads multipart, but those
            names are invalid in an AWS policy and would be rejected). Only Abort and
            ListMultipartUploadParts exist as their own actions.
          - BktMeta: GetBucketLocation, UNCONDITIONED. It is a bucket-level preflight (the S3
            client issues it on first use) and carries no `s3:prefix`, so gating it on one
            denies the preflight and aborts every op. It gives only the region.
            ListBucketMultipartUploads is not granted: it takes no prefix condition, and a
            mount does not use it (geesefs runs with `--no-expire-multipart`).
          - BktListScoped: ListBucket narrowed by `s3:prefix` — the only op where the prefix
            condition is both populated and load-bearing.
        Isolation is enforced by ObjRW's prefix-scoped ARN; a cross-prefix write is denied at
        the object resource, not the bucket.

        `read_only` swaps ObjRW for ObjRO: only GetObject and GetObjectAttributes, so the
        credentials can read and list the prefix but never put, delete or upload.
        """
        scope = f"{prefix.strip('/')}/*"
        objects = (
            {
                "Sid": "ObjRO",
                "Effect": "Allow",
                "Action": ["s3:GetObject", "s3:GetObjectAttributes"],
                "Resource": [f"arn:aws:s3:::{bucket}/{scope}"],
            }
            if read_only
            else {
                "Sid": "ObjRW",
                "Effect": "Allow",
                "Action": [
                    "s3:GetObject",
                    "s3:PutObject",
                    "s3:DeleteObject",
                    "s3:GetObjectAttributes",
                    "s3:AbortMultipartUpload",
                    "s3:ListMultipartUploadParts",
                ],
                "Resource": [f"arn:aws:s3:::{bucket}/{scope}"],
            }
        )
        return dumps(
            {
                "Version": "2012-10-17",
                "Statement": [
                    objects,
                    {
                        "Sid": "BktMeta",
                        "Effect": "Allow",
                        "Action": ["s3:GetBucketLocation"],
                        "Resource": [f"arn:aws:s3:::{bucket}"],
                    },
                    {
                        "Sid": "BktListScoped",
                        "Effect": "Allow",
                        "Action": ["s3:ListBucket"],
                        "Resource": [f"arn:aws:s3:::{bucket}"],
                        "Condition": {"StringLike": {"s3:prefix": [scope]}},
                    },
                ],
            }
        )

    async def sign_temp_credentials(
        self,
        *,
        bucket: str,
        prefix: str,
        duration_seconds: int = 900,
        read_only: bool = False,
    ) -> Credentials:
        """STS-sign short-lived credentials scoped to `<bucket>/<prefix>/*`.

        Both backends narrow a bucket-wide identity to one mount prefix with the SAME inline
        session `Policy` (see `_scope_policy`); only the STS verb differs, because the two
        stores authorize different ones (backend chosen by SIGNING_KEY presence, see
        `is_seaweedfs`):

        - SeaweedFS: the API presents a self-minted RS256 web-identity token to the store's
          OIDC IAM via `AssumeRoleWithWebIdentity` (see core/store/webidentity.py).
          `GetFederationToken` is unusable there — SeaweedFS returns actionless tokens.
        - Remote S3-compatible (AWS, MinIO): the API holds S3 credentials, so it calls
          `GetFederationToken` — SigV4-signed with those keys — against the store's STS
          endpoint (the S3 endpoint by default; AWS splits it onto `sts.<region>.*`).

        Isolation rests ENTIRELY on the session policy being present: the identity is
        bucket-wide, so a credential signed without the inline policy inherits the whole bucket
        (every tenant's mount). Fail closed — refuse to sign when no prefix-scoped policy exists.
        """
        if not self.enabled:
            raise MountStorageUnavailable()

        scope_policy = self._scope_policy(
            bucket=bucket, prefix=prefix, read_only=read_only
        )
        if not prefix.strip("/") or not scope_policy:
            raise MountStorageUnavailable(
                "Refusing to sign store credentials without a prefix-scoped session policy."
            )

        if self.is_seaweedfs:
            return await self._sign_web_identity(scope_policy, duration_seconds)
        return await self._sign_federation_token(scope_policy, duration_seconds)

    async def _sign_web_identity(
        self, scope_policy: str, duration_seconds: int
    ) -> Credentials:
        """SeaweedFS path: unauthenticated `AssumeRoleWithWebIdentity` against the store endpoint."""
        host, secure = self._host_secure()
        endpoint = f"{'https' if secure else 'http'}://{host}"
        # SeaweedFS validates DurationSeconds in [900, 43200], but the EFFECTIVE lifetime is
        # min(DurationSeconds, web-identity token expiry, maxSessionLength). The token-expiry cap
        # has no floor, so minting the token at the capped TTL is what lets a sub-900 TTL take
        # effect (the QA lever); DurationSeconds only has to stay inside the validated range.
        capped = min(duration_seconds, _SEAWEEDFS_MAX_SESSION_SECONDS)
        body = urlencode(
            {
                "Action": "AssumeRoleWithWebIdentity",
                "Version": "2011-06-15",
                "RoleArn": webidentity.role_arn(),
                "RoleSessionName": webidentity.STORE_SUBJECT,
                "WebIdentityToken": webidentity.mint_web_identity_token(
                    ttl_seconds=capped
                ),
                "DurationSeconds": str(max(capped, 900)),
                "Policy": scope_policy,
            }
        )

        async with aiohttp.ClientSession() as session:
            async with session.post(
                endpoint + "/",
                data=body,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            ) as resp:
                text = await resp.text()
                if resp.status != 200:
                    raise MountStorageUnavailable(
                        f"STS AssumeRoleWithWebIdentity failed ({resp.status})."
                    )

        return _parse_sts_credentials(text)

    async def _sign_federation_token(
        self, scope_policy: str, duration_seconds: int
    ) -> Credentials:
        """Remote-S3 path: SigV4-signed `GetFederationToken` against the store's STS endpoint.

        The STS endpoint defaults to the S3 endpoint (MinIO co-locates STS there); AWS splits
        it onto `sts.<region>.amazonaws.com`, set via AGENTA_STORE_STS_ENDPOINT_URL. Duration
        is clamped into STS's [900, 129600] range. The request is signed with the store's
        master keys; the returned credentials carry only the inline `Policy`'s permissions.
        """
        endpoint = (self._sts_endpoint_url or self._endpoint_url or "").rstrip("/")
        if not endpoint:
            raise MountStorageUnavailable(
                "Refusing to sign: no STS or S3 endpoint configured for the remote store."
            )
        body = urlencode(
            {
                "Action": "GetFederationToken",
                "Version": "2011-06-15",
                "Name": webidentity.STORE_SUBJECT,
                # AWS rejects anything outside its own range; clamp rather than fail the sign.
                "DurationSeconds": str(
                    min(max(duration_seconds, 900), _AWS_MAX_FEDERATION_SECONDS)
                ),
                "Policy": scope_policy,
            }
        )
        payload = body.encode()
        content_sha256 = sha256(payload).hexdigest()
        url = urlsplit(endpoint + "/")
        now = datetime.now(timezone.utc)
        headers = sign_v4_sts(
            "POST",
            url,
            self._region,
            {
                "Host": url.netloc,
                "Content-Type": "application/x-www-form-urlencoded",
                "X-Amz-Date": now.strftime("%Y%m%dT%H%M%SZ"),
            },
            Credentials(
                access_key=self._access_key,
                secret_key=self._secret_key,
            ),
            content_sha256,
            now,
        )

        async with aiohttp.ClientSession() as session:
            async with session.post(
                endpoint + "/", data=payload, headers=headers
            ) as resp:
                text = await resp.text()
                if resp.status != 200:
                    raise MountStorageUnavailable(
                        f"STS GetFederationToken failed ({resp.status})."
                    )

        return _parse_sts_credentials(text)

    async def _list_objects(self, bucket: str, **options) -> AsyncIterator:
        """Iterate a listing, with a missing bucket reported as unavailable storage."""
        try:
            async for obj in self._client().list_objects(bucket, **options):
                yield obj
        except S3Error as e:
            if e.code == "NoSuchBucket":
                raise MountStorageUnavailable(
                    "File storage is not ready yet. Try again in a moment."
                ) from e
            raise

    async def list_objects_v2(
        self,
        *,
        bucket: str,
        prefix: str,
    ) -> List[StoreObject]:
        """Return a StoreObject (key, size, mtime) for every object under `prefix`. `mtime` is the
        object store's LastModified as epoch milliseconds, or None when the store omits it."""
        results: List[StoreObject] = []
        # list_objects returns an async iterator directly (not a coroutine) and manages its
        # own http session; iterate it, do not `await` or `async with` the client. It can yield
        # a trailing None on an empty/last page, so skip falsy entries.
        async for obj in self._list_objects(bucket, prefix=prefix, recursive=True):
            if obj is None:
                continue
            results.append(_store_object(obj))
        return results

    async def list_objects_page(
        self,
        *,
        bucket: str,
        prefix: str,
        start_after: Optional[str] = None,
        max_keys: int = 500,
    ) -> "Tuple[List[StoreObject], bool]":
        """One PAGE of objects under `prefix`, in the store's lexicographic (= path) order, resuming
        strictly AFTER `start_after`. Returns `(objects, has_more)`. Streams lazily and stops after
        `max_keys` — so it NEVER enumerates a huge subtree; this is the basis for bounded counting
        (the caller carries the last key forward as `start_after`). One extra element is pulled to
        detect `has_more`, then dropped."""
        results: List[StoreObject] = []
        async for obj in self._list_objects(
            bucket, prefix=prefix, recursive=True, start_after=start_after or None
        ):
            if obj is None:
                continue
            # We already have a full page — the presence of one more object means more remain.
            if len(results) >= max_keys:
                return results, True
            results.append(_store_object(obj))
        return results, False

    async def list_objects_shallow(
        self,
        *,
        bucket: str,
        prefix: str,
        max_keys: Optional[int] = None,
    ) -> "tuple[List[StoreObject], List[str]]":
        """One directory LEVEL under `prefix` (delimiter `/`): the immediate file objects, plus the
        immediate subdirectory prefixes (full keys ending in `/`). Lets a caller descend the tree and
        prune whole subtrees (a gitignored `node_modules`) WITHOUT enumerating their contents — the
        `recursive=True` flat listing has no way to exclude a prefix, so a mount full of dependency
        files must otherwise be scanned in its entirety.

        With `max_keys`, the listing stops pulling from the store once it holds that many entries,
        so a level with 50,000 objects costs at most `max_keys` of them. The prefix's own
        empty-folder marker is skipped then, so it never spends the budget."""
        files: List[StoreObject] = []
        subdirs: List[str] = []
        if max_keys is not None and max_keys <= 0:
            return files, subdirs
        async for obj in self._list_objects(bucket, prefix=prefix, recursive=False):
            if obj is None:
                continue
            name = obj.object_name
            if max_keys is not None and name == prefix:
                continue
            # A common-prefix (subdir) or an explicit empty-folder marker both end in `/`.
            if getattr(obj, "is_dir", False) or name.endswith("/"):
                subdirs.append(name)
            else:
                files.append(_store_object(obj, key=name))
            if max_keys is not None and len(files) + len(subdirs) >= max_keys:
                break
        return files, subdirs

    async def get_object(
        self,
        *,
        bucket: str,
        key: str,
    ) -> bytes:
        body, _ = await self.get_object_with_etag(bucket=bucket, key=key)
        return body

    async def get_object_with_etag(
        self,
        *,
        bucket: str,
        key: str,
        max_bytes: Optional[int] = None,
    ) -> Tuple[bytes, Optional[str]]:
        """The object's bytes plus its etag, read off the GET response in one round trip.

        With `max_bytes`, an object larger than the limit raises `StoreObjectTooLarge` without
        buffering more than `max_bytes + 1` bytes of it."""
        client = self._client()
        # get_object needs an explicit aiohttp session (miniopy-async 1.21 signature) and hands
        # back a streaming ClientResponse; own the session so it outlives the body read.
        async with aiohttp.ClientSession() as session:
            try:
                resp = await client.get_object(bucket, key, session)
            except S3Error as e:
                if e.code == "NoSuchBucket":
                    raise MountStorageUnavailable(
                        "Mount storage bucket is unavailable."
                    ) from e
                if e.code in _NOT_FOUND_CODES:
                    raise MountFileNotFound() from e
                raise
            try:
                if max_bytes is None:
                    body = await resp.content.read()
                else:
                    body = await _read_bounded(resp, max_bytes)
            finally:
                await resp.release()
            return body, _normalize_etag(resp.headers.get("ETag"))

    async def stat_object(
        self,
        *,
        bucket: str,
        key: str,
    ) -> StoreObject:
        client = self._client()
        try:
            obj = await client.stat_object(bucket, key)
        except S3Error as e:
            if e.code == "NoSuchBucket":
                raise MountStorageUnavailable(
                    "Mount storage bucket is unavailable."
                ) from e
            if e.code in _NOT_FOUND_CODES:
                raise MountFileNotFound() from e
            raise
        return _store_object(obj, key=key)

    async def _current_etag(self, *, bucket: str, key: str) -> Optional[str]:
        try:
            return (await self.stat_object(bucket=bucket, key=key)).etag
        except MountFileNotFound:
            return None

    async def put_object(
        self,
        *,
        bucket: str,
        key: str,
        body: bytes,
        if_match: Optional[str] = None,
        if_none_match_any: bool = False,
    ) -> StorePutResult:
        """Write `body` to `key`. With `if_match` the put only succeeds when the object's current
        etag equals it; with `if_none_match_any` only when the key does not exist. Either
        condition failing raises `StorePreconditionFailed` carrying the current etag (None when
        the key is absent).

        The conditions ride natively as `If-Match` / `If-None-Match: *` headers, which the store
        checks atomically (verified against the bundled SeaweedFS; AWS S3, MinIO and R2 honour
        the same headers). miniopy's public `put_object` rewrites unknown headers into
        `x-amz-meta-*`, so the conditional path goes through its single-shot `_put_object`.
        """
        client = self._client()
        if if_match is None and not if_none_match_any:
            try:
                result = await client.put_object(
                    bucket, key, BytesIO(body), length=len(body)
                )
            except S3Error as e:
                if e.code == "NoSuchBucket":
                    raise MountStorageUnavailable(
                        "Mount storage bucket is unavailable."
                    ) from e
                raise
            return StorePutResult(size=len(body), etag=_normalize_etag(result.etag))

        headers = {"Content-Type": "application/octet-stream"}
        if if_match is not None:
            headers["If-Match"] = _quote_etag(if_match)
        if if_none_match_any:
            headers["If-None-Match"] = "*"
        try:
            result = await client._put_object(bucket, key, body, headers)
        except S3Error as e:
            if e.code == "NoSuchBucket":
                raise MountStorageUnavailable(
                    "Mount storage bucket is unavailable."
                ) from e
            # AWS answers an If-Match on a missing key with 404 rather than 412; both mean the
            # condition did not hold.
            if e.code == "PreconditionFailed" or (
                if_match is not None and e.code in _NOT_FOUND_CODES
            ):
                raise StorePreconditionFailed(
                    await self._current_etag(bucket=bucket, key=key)
                ) from e
            raise
        return StorePutResult(size=len(body), etag=_normalize_etag(result.etag))

    async def delete_object_if_match(
        self,
        *,
        bucket: str,
        key: str,
        if_match: str,
    ) -> int:
        """Delete `key` only if its current etag equals `if_match`; raises
        `StorePreconditionFailed` (current etag, None when absent) otherwise. Returns 1.

        Emulated as stat-compare-delete: conditional DeleteObject is not portable across
        S3-compatible stores. A write landing between the stat and the delete is therefore
        not caught — the window is one round trip, and the caller holds the etag it wants
        gone, so the worst case is deleting a version it never saw.
        """
        current = await self._current_etag(bucket=bucket, key=key)
        if current is None or current != _normalize_etag(if_match):
            raise StorePreconditionFailed(current)
        client = self._client()
        try:
            await client.remove_object(bucket, key)
        except S3Error as e:
            if e.code == "NoSuchBucket":
                raise MountStorageUnavailable(
                    "Mount storage bucket is unavailable."
                ) from e
            raise
        return 1

    async def put_object_if_absent(self, *, bucket: str, key: str, body: bytes) -> bool:
        # The public miniopy uploader rewrites metadata into x-amz-meta-* headers.
        # Its single-object primitive preserves the S3 conditional request header.
        try:
            await self._client()._put_object(bucket, key, body, {"If-None-Match": "*"})
        except S3Error as exc:
            if exc.code == "NoSuchBucket":
                raise MountStorageUnavailable(
                    "Mount storage bucket is unavailable."
                ) from exc
            if exc.code == "PreconditionFailed":
                return False
            raise
        return True

    async def delete_keys(
        self,
        *,
        bucket: str,
        keys: List[str],
    ) -> int:
        if not keys:
            return 0
        client = self._client()
        # remove_objects is a coroutine returning an async iterator of FAILED deletes (1.21);
        # await it, then drain so the deletes commit.
        errors = await client.remove_objects(
            bucket,
            [DeleteObject(key) for key in keys],
        )
        async for _ in errors:
            pass
        return len(keys)

    async def delete_prefix(
        self,
        *,
        bucket: str,
        prefix: str,
    ) -> int:
        """Delete every key under `prefix` (cascades a folder). Returns count."""
        objects = await self.list_objects_v2(bucket=bucket, prefix=prefix)
        keys = [obj.key for obj in objects]
        return await self.delete_keys(bucket=bucket, keys=keys)
