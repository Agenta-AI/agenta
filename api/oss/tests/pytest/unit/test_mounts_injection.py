"""Unit tests for sandbox-injection bind + signing (M7).

Two layers, both against in-memory fakes:
1. ``get_or_create_session_cwd`` mints the deterministic session slug and upserts —
   the same session id resolves to the same row (get-or-create idempotency).
2. ``sign_mount_credentials`` derives the prefix-scoped policy, returns scoped temp
   credentials, and never leaks the master key.

The real STS call (a signed ``AssumeRoleWithWebIdentity`` against the S3 endpoint) is covered
live against the docker-compose SeaweedFS in the acceptance suite; the fakes here exercise
the service-side derivation (prefix, bucket, policy scope, XML parsing, master-key isolation).
"""

from typing import Dict, Optional
from urllib.parse import parse_qs
from uuid import uuid4, uuid5, NAMESPACE_DNS

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from oss.src.core.mounts.dtos import Mount, MountCreate
from oss.src.core.mounts.service import (
    MountsService,
    mint_session_slug,
    _SESSION_CWD_NAME,
)
from oss.src.core.mounts.types import MountStorageUnavailable
from oss.src.core.store import webidentity
from oss.src.utils.env import env


_MOUNTS_NAMESPACE = uuid5(uuid5(NAMESPACE_DNS, "agenta"), "mounts")
_BUCKET = "agenta-test"
_MASTER_KEY = "MASTER-ACCESS"
_MASTER_SECRET = "MASTER-SECRET"


@pytest.fixture(scope="module")
def _store_jwt_pem() -> str:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode()


@pytest.fixture(autouse=True)
def _store_jwt_key(monkeypatch, _store_jwt_pem):
    """The bundled store has no built-in signing key, so each test sets its own."""
    monkeypatch.setattr(env.store, "jwt_private_key", _store_jwt_pem)
    webidentity._private_key.cache_clear()
    yield
    webidentity._private_key.cache_clear()


# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


class _FakeCredentials:
    def __init__(self, access_key, secret_key, session_token):
        self.access_key = access_key
        self.secret_key = secret_key
        self.session_token = session_token
        self._expiration = None


class _FakeStorage:
    """Records the scope it was asked to sign; returns scoped (non-master) creds."""

    def __init__(self):
        self.signed_with: Optional[dict] = None
        self.endpoint_url = "http://seaweedfs:8333"
        self.region = "us-east-1"

    async def sign_temp_credentials(
        self, *, bucket, prefix, duration_seconds, read_only=False
    ):
        self.signed_with = {
            "bucket": bucket,
            "prefix": prefix,
            "duration_seconds": duration_seconds,
        }
        return _FakeCredentials(
            access_key="SCOPED-ACCESS",
            secret_key="SCOPED-SECRET",
            session_token="SCOPED-TOKEN",
        )


class _UpsertDAO:
    """Keys rows by (project_id, slug), mirroring uq_mounts_project_id_slug."""

    def __init__(self):
        self._by_slug: Dict[tuple, Mount] = {}

    async def upsert_mount(self, *, project_id, user_id, mount_create: MountCreate):
        key = (project_id, mount_create.slug)
        existing = self._by_slug.get(key)
        if existing is not None:
            return existing
        mount_id = uuid4()
        mount = Mount(
            id=mount_id,
            project_id=project_id,
            storage_prefix=f"mounts/{project_id}/{mount_id}",
            slug=mount_create.slug,
            name=mount_create.name,
            session_id=mount_create.session_id,
        )
        self._by_slug[key] = mount
        return mount

    async def fetch_mount(self, *, project_id, mount_id):
        for mount in self._by_slug.values():
            if mount.id == mount_id:
                return mount
        return None


def _make_service(namespace=None):
    dao = _UpsertDAO()
    storage = _FakeStorage()
    service = MountsService(
        mounts_dao=dao,
        mounts_store=storage,
        credential_signer=storage,
        bucket=_BUCKET,
        namespace=namespace,
    )
    return service, dao, storage


# ---------------------------------------------------------------------------
# get_or_create_session_cwd
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
class TestGetOrCreateSessionCwd:
    async def test_mints_deterministic_cwd_slug(self):
        service, _, _ = _make_service()
        pid, uid = uuid4(), uuid4()

        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        assert mount.slug == mint_session_slug(session_id="sess-1", name="cwd")
        assert mount.name == _SESSION_CWD_NAME
        assert mount.session_id == "sess-1"

    async def test_idempotent_same_session_same_row(self):
        service, _, _ = _make_service()
        pid, uid = uuid4(), uuid4()

        first = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )
        second = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        assert first.id == second.id

    async def test_different_sessions_get_different_rows(self):
        service, _, _ = _make_service()
        pid, uid = uuid4(), uuid4()

        a = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )
        b = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-2"
        )

        assert a.id != b.id
        assert a.slug != b.slug


# ---------------------------------------------------------------------------
# sign_mount_credentials
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
class TestSignMountCredentials:
    async def test_file_store_alone_cannot_issue_credentials(self):
        storage = _FakeStorage()
        service = MountsService(
            mounts_dao=_UpsertDAO(), mounts_store=storage, bucket=_BUCKET
        )
        pid = uuid4()
        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uuid4(), session_id="sess-1"
        )
        with pytest.raises(MountStorageUnavailable):
            await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)
        assert storage.signed_with is None

    async def test_scopes_policy_to_mount_prefix(self):
        service, _, storage = _make_service()
        pid, uid = uuid4(), uuid4()
        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        creds = await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)

        # Prefix is identity-derived: mounts/<project_id>/<mount_id> (slug-independent).
        assert storage.signed_with["prefix"] == f"mounts/{pid}/{mount.id}"
        assert storage.signed_with["bucket"] == _BUCKET
        assert creds.prefix == f"mounts/{pid}/{mount.id}"
        assert creds.bucket == _BUCKET

    async def test_namespace_prefixes_the_signed_scope(self):
        # A store namespace ("database") carves the shared bucket: the STS scope, and thus the
        # signed credential, is anchored at <namespace>/mounts/<pid>/<mid> — the mount row stays
        # the leaf, so isolation is unchanged, only qualified one level deeper.
        service, _, storage = _make_service(namespace="env-ephemeral-42")
        pid, uid = uuid4(), uuid4()
        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        creds = await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)

        expected = f"env-ephemeral-42/mounts/{pid}/{mount.id}"
        assert storage.signed_with["prefix"] == expected
        assert creds.prefix == expected

    async def test_no_namespace_keeps_byte_identical_layout(self):
        # Unset namespace must not introduce an empty leading segment (no "/mounts/...").
        service, _, storage = _make_service(namespace=None)
        pid, uid = uuid4(), uuid4()
        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)

        assert storage.signed_with["prefix"] == f"mounts/{pid}/{mount.id}"
        assert not storage.signed_with["prefix"].startswith("/")

    async def test_returns_scoped_not_master_credentials(self):
        service, _, _ = _make_service()
        pid, uid = uuid4(), uuid4()
        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        creds = await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)

        assert creds.access_key == "SCOPED-ACCESS"
        assert creds.secret_key == "SCOPED-SECRET"
        assert creds.session_token == "SCOPED-TOKEN"
        # The master credentials must NOT be what's handed out.
        assert creds.access_key != _MASTER_KEY
        assert creds.secret_key != _MASTER_SECRET

    async def test_bounded_ttl_by_default(self):
        service, _, storage = _make_service()
        pid, uid = uuid4(), uuid4()
        mount = await service.get_or_create_session_cwd(
            project_id=pid, user_id=uid, session_id="sess-1"
        )

        await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)

        # Bounded at the 12h default (SeaweedFS's maxSessionLength ceiling; the runner's
        # 11h run deadline must fit under it — see MountsConfig.credentials_ttl_seconds).
        assert 0 < storage.signed_with["duration_seconds"] <= 43200

    async def test_unavailable_without_storage(self):
        dao = _UpsertDAO()
        service = MountsService(mounts_dao=dao, mounts_store=None, bucket=_BUCKET)
        pid, uid = uuid4(), uuid4()
        mount = await dao.upsert_mount(
            project_id=pid,
            user_id=uid,
            mount_create=MountCreate(slug="x"),
        )

        with pytest.raises(MountStorageUnavailable):
            await service.sign_mount_credentials(project_id=pid, mount_id=mount.id)


# ---------------------------------------------------------------------------
# Policy scope string (storage layer)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
class TestStoragePolicyScope:
    async def test_policy_resource_targets_only_the_mount_prefix(self):
        from json import loads

        from oss.src.core.store.storage import ObjectStore

        storage = ObjectStore(
            endpoint_url="http://seaweedfs:8333",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
        )

        pid, mid = uuid4(), uuid4()
        prefix = f"{pid}/{mid}"
        policy = loads(storage._scope_policy(bucket=_BUCKET, prefix=prefix))

        resources = [
            r
            for stmt in policy["Statement"]
            for r in (
                stmt["Resource"]
                if isinstance(stmt["Resource"], list)
                else [stmt["Resource"]]
            )
        ]
        # Object actions scoped to exactly this mount's prefix; nothing broader.
        assert f"arn:aws:s3:::{_BUCKET}/{prefix}/*" in resources
        assert all(
            r in (f"arn:aws:s3:::{_BUCKET}/{prefix}/*", f"arn:aws:s3:::{_BUCKET}")
            for r in resources
        )

    @pytest.mark.parametrize("read_only", [False, True])
    async def test_bucket_level_grants_are_only_the_region_preflight(self, read_only):
        """Every bucket-level action is either narrowed to the mount prefix or is the region
        preflight. Multipart upload listing takes no prefix condition, so it is not granted."""
        from json import loads

        from oss.src.core.store.storage import ObjectStore

        storage = ObjectStore(
            endpoint_url="http://seaweedfs:8333",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
        )
        prefix = f"mounts/{uuid4()}/{uuid4()}"
        policy = loads(
            storage._scope_policy(bucket=_BUCKET, prefix=prefix, read_only=read_only)
        )

        bucket_wide = {
            action
            for stmt in policy["Statement"]
            if stmt["Resource"] == [f"arn:aws:s3:::{_BUCKET}"]
            and "Condition" not in stmt
            for action in stmt["Action"]
        }
        actions = {action for stmt in policy["Statement"] for action in stmt["Action"]}
        assert bucket_wide == {"s3:GetBucketLocation"}
        assert "s3:ListBucketMultipartUploads" not in actions
        assert not any("*" in action for action in actions)

    async def test_read_only_policy_grants_no_write_or_delete(self):
        from json import loads

        from oss.src.core.store.storage import ObjectStore

        storage = ObjectStore(
            endpoint_url="http://seaweedfs:8333",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
        )
        prefix = f"{uuid4()}/{uuid4()}"
        policy = loads(
            storage._scope_policy(bucket=_BUCKET, prefix=prefix, read_only=True)
        )
        actions = {action for stmt in policy["Statement"] for action in stmt["Action"]}
        assert actions == {
            "s3:GetObject",
            "s3:GetObjectAttributes",
            "s3:GetBucketLocation",
            "s3:ListBucket",
        }
        objects = next(s for s in policy["Statement"] if s["Sid"] == "ObjRO")
        assert objects["Resource"] == [f"arn:aws:s3:::{_BUCKET}/{prefix}/*"]
        listing = next(s for s in policy["Statement"] if s["Sid"] == "BktListScoped")
        assert listing["Condition"] == {"StringLike": {"s3:prefix": [f"{prefix}/*"]}}

        read_write = loads(storage._scope_policy(bucket=_BUCKET, prefix=prefix))
        assert "s3:PutObject" in read_write["Statement"][0]["Action"]
        assert "s3:DeleteObject" in read_write["Statement"][0]["Action"]

    async def test_sign_passes_the_read_only_policy_to_sts(self, monkeypatch):
        from json import loads

        from oss.src.core.store.storage import ObjectStore

        storage = ObjectStore(
            endpoint_url="http://seaweedfs:8333",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
        )
        seen = {}

        async def fake_sign(policy, duration_seconds):
            seen["policy"] = loads(policy)
            return _FakeCredentials("a", "b", "c")

        monkeypatch.setattr(storage, "_sign_web_identity", fake_sign)
        monkeypatch.setattr(storage, "_sign_federation_token", fake_sign)
        await storage.sign_temp_credentials(
            bucket=_BUCKET, prefix="org/mount", read_only=True
        )
        assert seen["policy"]["Statement"][0]["Sid"] == "ObjRO"

    async def test_parses_sts_credentials_xml(self):
        from oss.src.core.store.storage import _parse_sts_credentials

        xml = (
            '<?xml version="1.0"?>'
            '<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">'
            "<AssumeRoleWithWebIdentityResult><Credentials>"
            "<AccessKeyId>ASIASCOPED</AccessKeyId>"
            "<SecretAccessKey>scoped-secret</SecretAccessKey>"
            "<SessionToken>scoped-token</SessionToken>"
            "<Expiration>2026-06-30T08:00:00Z</Expiration>"
            "</Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>"
        )
        creds = _parse_sts_credentials(xml)
        assert creds.access_key == "ASIASCOPED"
        assert creds.secret_key == "scoped-secret"
        assert creds.session_token == "scoped-token"
        # The scoped key is NOT the master key.
        assert creds.access_key != _MASTER_KEY


# ---------------------------------------------------------------------------
# STS backend fork (storage layer): remote AWS S3 vs bundled SeaweedFS
# ---------------------------------------------------------------------------


class _CapturingPost:
    """Stand-in for aiohttp.ClientSession that captures the one POST and returns fixed XML."""

    def __init__(self, xml: str):
        self._xml = xml
        self.url = None
        self.data = None
        self.headers = None

    def post(self, url, data=None, headers=None):
        self.url = url
        self.data = data.decode() if isinstance(data, (bytes, bytearray)) else data
        self.headers = headers
        capturer = self

        class _Resp:
            status = 200

            async def text(self):
                return capturer._xml

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

        return _Resp()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False


_STS_XML = (
    '<?xml version="1.0"?>'
    '<GetFederationTokenResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">'
    "<GetFederationTokenResult><Credentials>"
    "<AccessKeyId>ASIASCOPED</AccessKeyId>"
    "<SecretAccessKey>scoped-secret</SecretAccessKey>"
    "<SessionToken>scoped-token</SessionToken>"
    "<Expiration>2026-06-30T08:00:00Z</Expiration>"
    "</Credentials></GetFederationTokenResult></GetFederationTokenResponse>"
)


@pytest.mark.asyncio
class TestStsBackendFork:
    async def test_remote_s3_uses_signed_get_federation_token(self, monkeypatch):
        import oss.src.core.store.storage as storage_mod
        from oss.src.core.store.storage import ObjectStore

        # No signing key => remote S3; explicit STS endpoint (AWS split host).
        store = ObjectStore(
            endpoint_url="https://s3.eu-central-1.amazonaws.com",
            sts_endpoint_url="https://sts.eu-central-1.amazonaws.com",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
            region="eu-central-1",
        )
        assert store.is_seaweedfs is False

        cap = _CapturingPost(_STS_XML)
        monkeypatch.setattr(storage_mod.aiohttp, "ClientSession", lambda: cap)

        creds = await store.sign_temp_credentials(
            bucket=_BUCKET, prefix="ns/mounts/p/m", duration_seconds=900
        )

        # Posts to the configured STS endpoint, GetFederationToken, SigV4-signed with the key.
        assert cap.url == "https://sts.eu-central-1.amazonaws.com/"
        assert "Action=GetFederationToken" in cap.data
        assert "Policy=" in cap.data
        assert cap.headers["Authorization"].startswith("AWS4-HMAC-SHA256 Credential=")
        assert "/eu-central-1/sts/aws4_request" in cap.headers["Authorization"]
        # Scoped creds returned, not the master key.
        assert creds.access_key == "ASIASCOPED"
        assert creds.access_key != _MASTER_KEY

    async def test_remote_s3_sts_defaults_to_s3_endpoint(self, monkeypatch):
        import oss.src.core.store.storage as storage_mod
        from oss.src.core.store.storage import ObjectStore

        # No sts_endpoint_url => STS posts to the S3 endpoint (MinIO co-locates it).
        store = ObjectStore(
            endpoint_url="http://minio:9000",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
            region="us-east-1",
        )
        cap = _CapturingPost(_STS_XML)
        monkeypatch.setattr(storage_mod.aiohttp, "ClientSession", lambda: cap)

        await store.sign_temp_credentials(
            bucket=_BUCKET, prefix="mounts/p/m", duration_seconds=60
        )
        assert cap.url == "http://minio:9000/"
        assert "Action=GetFederationToken" in cap.data

    async def test_seaweedfs_uses_web_identity_against_endpoint(self, monkeypatch):
        import oss.src.core.store.storage as storage_mod
        from oss.src.core.store.storage import ObjectStore

        # Signing key present => bundled SeaweedFS.
        store = ObjectStore(
            endpoint_url="http://seaweedfs:8333",
            access_key=_MASTER_KEY,
            secret_key=_MASTER_SECRET,
            signing_key="dummy-signing-key",
        )
        assert store.is_seaweedfs is True

        cap = _CapturingPost(_STS_XML)
        monkeypatch.setattr(storage_mod.aiohttp, "ClientSession", lambda: cap)

        await store.sign_temp_credentials(
            bucket=_BUCKET, prefix="mounts/p/m", duration_seconds=900
        )

        # Web-identity, unauthenticated, posted to the store endpoint (not AWS STS).
        assert cap.url == "http://seaweedfs:8333/"
        assert "Action=AssumeRoleWithWebIdentity" in cap.data
        assert "WebIdentityToken=" in cap.data
        assert "Authorization" not in (cap.headers or {})


# ---------------------------------------------------------------------------
# Credential lifetime: STS duration clamps + web-identity token lifetime
# ---------------------------------------------------------------------------


def _seaweedfs_store():
    from oss.src.core.store.storage import ObjectStore

    return ObjectStore(
        endpoint_url="http://seaweedfs:8333",
        access_key=_MASTER_KEY,
        secret_key=_MASTER_SECRET,
        signing_key="dummy-signing-key",
    )


def _remote_s3_store():
    from oss.src.core.store.storage import ObjectStore

    return ObjectStore(
        endpoint_url="https://s3.eu-central-1.amazonaws.com",
        sts_endpoint_url="https://sts.eu-central-1.amazonaws.com",
        access_key=_MASTER_KEY,
        secret_key=_MASTER_SECRET,
        region="eu-central-1",
    )


async def _capture_sign(
    monkeypatch, *, store, duration_seconds: int, xml: str = _STS_XML
):
    """Sign against a captured POST; returns the request body fields as parsed form data."""
    import oss.src.core.store.storage as storage_mod

    cap = _CapturingPost(xml)
    monkeypatch.setattr(storage_mod.aiohttp, "ClientSession", lambda: cap)
    await store.sign_temp_credentials(
        bucket=_BUCKET, prefix="mounts/p/m", duration_seconds=duration_seconds
    )
    return parse_qs(cap.data)


def _token_lifetime_seconds(token: str) -> int:
    claims = jwt.decode(token, options={"verify_signature": False})
    return claims["exp"] - claims["iat"]


@pytest.mark.asyncio
class TestStsDurations:
    @pytest.mark.parametrize(
        "ttl, expected_duration, expected_token_lifetime",
        [
            # The requested hour, honestly: the token no longer caps the session at 15 minutes.
            (3600, 3600, 3600),
            # Sub-900 is a hard SeaweedFS request error, so DurationSeconds is floored and the
            # short lifetime is delivered through the token expiry, which has no floor.
            (120, 900, 120),
            # Both capped at SeaweedFS's 12h maxSessionLength.
            (90000, 43200, 43200),
        ],
    )
    async def test_seaweedfs_clamps_duration_and_matches_token_lifetime(
        self, monkeypatch, ttl, expected_duration, expected_token_lifetime
    ):
        fields = await _capture_sign(
            monkeypatch, store=_seaweedfs_store(), duration_seconds=ttl
        )

        assert fields["Action"] == ["AssumeRoleWithWebIdentity"]
        assert fields["DurationSeconds"] == [str(expected_duration)]
        assert (
            _token_lifetime_seconds(fields["WebIdentityToken"][0])
            == expected_token_lifetime
        )

    @pytest.mark.parametrize(
        "ttl, expected_duration",
        [(60, 900), (3600, 3600), (200000, 129600)],
    )
    async def test_federation_token_duration_clamped_to_aws_range(
        self, monkeypatch, ttl, expected_duration
    ):
        fields = await _capture_sign(
            monkeypatch, store=_remote_s3_store(), duration_seconds=ttl
        )

        assert fields["Action"] == ["GetFederationToken"]
        assert fields["DurationSeconds"] == [str(expected_duration)]


_STS_XML_NO_EXPIRATION = _STS_XML.replace(
    "<Expiration>2026-06-30T08:00:00Z</Expiration>", ""
)

_STS_XML_BAD_EXPIRATION = _STS_XML.replace(
    "<Expiration>2026-06-30T08:00:00Z</Expiration>",
    "<Expiration>not-a-date</Expiration>",
)


@pytest.mark.asyncio
class TestStsExpiryFailsClosed:
    @pytest.mark.parametrize("xml", [_STS_XML_NO_EXPIRATION, _STS_XML_BAD_EXPIRATION])
    @pytest.mark.parametrize("store_factory", [_seaweedfs_store, _remote_s3_store])
    async def test_sign_refuses_credentials_without_a_usable_expiry(
        self, monkeypatch, store_factory, xml
    ):
        # The runner reads a missing expiry as "never expires", so an unusable one must not
        # reach it as a signed credential.
        with pytest.raises(MountStorageUnavailable):
            await _capture_sign(
                monkeypatch,
                store=store_factory(),
                duration_seconds=3600,
                xml=xml,
            )


# ---------------------------------------------------------------------------
# TTL configuration (env)
# ---------------------------------------------------------------------------


class TestMountsCredentialsTtlConfig:
    @pytest.mark.parametrize(
        "value, expected",
        [
            (None, 43200),
            ("120", 120),
            # An unset compose passthrough delivers an empty string, not an absent variable.
            ("", 43200),
        ],
    )
    def test_credentials_ttl_reads_the_env_at_instantiation(
        self, monkeypatch, value, expected
    ):
        from oss.src.utils.env import MountsConfig

        if value is None:
            monkeypatch.delenv("AGENTA_MOUNTS_CREDENTIALS_TTL_SECONDS", raising=False)
        else:
            monkeypatch.setenv("AGENTA_MOUNTS_CREDENTIALS_TTL_SECONDS", value)
        assert MountsConfig().credentials_ttl_seconds == expected
