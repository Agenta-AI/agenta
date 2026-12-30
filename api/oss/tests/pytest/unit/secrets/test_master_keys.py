"""The two master keys. Google Cloud KMS is a stand-in here (`httpx.MockTransport`): it
checks and answers the documented fields, and no test calls the real service."""

import asyncio
import base64
import hashlib
import json
from uuid import uuid4

import httpx
import pytest
from google.auth.exceptions import DefaultCredentialsError, RefreshError, TransportError

import oss.src.core.secrets.master_keys as master_keys
import oss.src.core.secrets.security_log as security_log
from oss.src.core.secrets.master_keys import KmsMasterKey, LocalMasterKey, _crc32c
from oss.src.core.secrets.types import (
    MasterKeyRefused,
    SecretDoesNotOpen,
    MasterKeyMisconfigured,
    MasterKeyUnavailable,
)
from oss.tests.pytest.utils.fake_kms import KMS_NAME, FakeKms, kms_error

KEY = bytes(range(32))


@pytest.fixture
def anyio_backend():
    return "asyncio"


pytestmark = pytest.mark.anyio


def _place():
    return {"organization_id": uuid4(), "data_key_id": uuid4()}


# -- local ----------------------------------------------------------------------------


async def test_the_local_master_key_opens_only_its_own_data_key():
    local = await LocalMasterKey.from_crypt_key("a" * 40)
    again = await LocalMasterKey.from_crypt_key("a" * 40)
    other = await LocalMasterKey.from_crypt_key("b" * 40)
    place = _place()
    wrapped = await local.wrap(key=KEY, **place)

    assert KEY not in wrapped
    assert again.name == local.name != other.name
    assert await again.unwrap(wrapped_key=wrapped, **place) == KEY
    for opener, where in (
        (other, place),
        (local, {**place, "organization_id": uuid4()}),
        (local, {**place, "data_key_id": uuid4()}),
    ):
        with pytest.raises(SecretDoesNotOpen):
            await opener.unwrap(wrapped_key=wrapped, **where)


async def test_the_local_master_key_never_changes():
    """A change makes every data key that this master key wrapped unreadable."""
    local = await LocalMasterKey.from_crypt_key("a fixed crypt key for this test")
    assert local.name == "local:d9c06f60a9621b49"
    assert local._key.hex() == (
        "e1b81b3ca99d9012542f9ed2a6e31b96395022a66600db8d6725011d9586b548"
    )


async def test_the_local_id_is_no_plain_hash_of_the_crypt_key():
    crypt_key = "a" * 40
    local = await LocalMasterKey.from_crypt_key(crypt_key)
    key_id = local.name.removeprefix("local:")
    assert len(key_id) == 16
    for name in hashlib.algorithms_guaranteed - {"shake_128", "shake_256"}:
        assert key_id not in hashlib.new(name, crypt_key.encode()).hexdigest()
    assert key_id not in local._key.hex()


@pytest.mark.parametrize("crypt_key", ["", "  ", "replace-me"])
async def test_an_empty_or_placeholder_crypt_key_is_refused(crypt_key):
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_CRYPT_KEY"):
        await LocalMasterKey.from_crypt_key(crypt_key)


# -- KMS ------------------------------------------------------------------------------


def test_crc32c_matches_the_published_check_value():
    assert _crc32c(b"123456789") == str(0xE3069283)
    assert _crc32c(b"") == "0"


async def test_kms_wraps_and_unwraps_with_every_checksum():
    kms = FakeKms()
    master = kms.master_key()
    place = _place()
    wrapped = await master.wrap(key=KEY, **place)
    assert await master.unwrap(wrapped_key=wrapped, **place) == KEY
    assert [call.operation for call in kms.calls] == ["encrypt", "decrypt"]
    assert kms.calls[0].headers["authorization"] == "Bearer fake-token"
    with pytest.raises(SecretDoesNotOpen):
        await master.unwrap(wrapped_key=wrapped, **_place())


@pytest.mark.parametrize(
    "operation, change",
    [
        ("encrypt", {"verifiedPlaintextCrc32c": False}),
        ("encrypt", {"verifiedAdditionalAuthenticatedDataCrc32c": None}),
        ("encrypt", {"ciphertextCrc32c": "1"}),
        ("encrypt", {"ciphertext": "not base64!"}),
        ("encrypt", {"name": KMS_NAME + "2/cryptoKeyVersions/1"}),
        ("encrypt", {"name": None}),
        ("decrypt", {"plaintextCrc32c": "1"}),
        ("decrypt", {"plaintextCrc32c": None}),
        ("decrypt", {"plaintext": None}),
    ],
)
async def test_an_answer_of_kms_that_does_not_check_out_is_refused(operation, change):
    kms = FakeKms()
    master, place = kms.master_key(), _place()
    wrapped = await master.wrap(key=KEY, **place)
    kms.change_answer = change
    with pytest.raises(MasterKeyRefused):
        if operation == "encrypt":
            await master.wrap(key=KEY, **place)
        else:
            await master.unwrap(wrapped_key=wrapped, **place)


def _raises(error):
    def answer(_request):
        raise error

    return answer


def _status(status):
    return lambda _request: httpx.Response(status, json={"error": {"code": status}})


def _redirect(request):
    return httpx.Response(307, headers={"location": str(request.url)})


@pytest.mark.parametrize(
    "failure, expected, requests",
    [
        (_status(429), MasterKeyUnavailable, 2),
        (_status(500), MasterKeyUnavailable, 2),
        (_status(503), MasterKeyUnavailable, 2),
        (_raises(httpx.ConnectError("down")), MasterKeyUnavailable, 2),
        (_raises(httpx.ReadTimeout("slow")), MasterKeyUnavailable, 2),
        (kms_error(400, "INVALID_ARGUMENT"), SecretDoesNotOpen, 1),
        (kms_error(400, "FAILED_PRECONDITION"), MasterKeyRefused, 1),
        (_status(400), MasterKeyRefused, 1),
        (lambda _: httpx.Response(400, text="<html>"), MasterKeyRefused, 1),
        (_status(401), MasterKeyRefused, 1),
        (_status(403), MasterKeyRefused, 1),
        (_status(404), MasterKeyRefused, 1),
        (_redirect, MasterKeyRefused, 1),
        (_raises(RuntimeError("?")), MasterKeyRefused, 1),
        (lambda _: httpx.Response(200, text="<html>"), MasterKeyRefused, 1),
        (lambda _: httpx.Response(200, json=[]), MasterKeyRefused, 1),
    ],
)
async def test_what_each_failure_of_kms_means(failure, expected, requests):
    kms = FakeKms()
    kms.failure = failure
    with pytest.raises(expected):
        await kms.master_key().unwrap(wrapped_key=b"wrapped", **_place())
    assert len(kms.calls) == requests


async def test_one_retry_is_enough_for_a_short_failure():
    kms = FakeKms()
    master, place = kms.master_key(), _place()
    wrapped = await master.wrap(key=KEY, **place)
    answers = iter([_status(503)])
    kms.failure = lambda request: next(answers, lambda _: None)(request)
    assert await master.unwrap(wrapped_key=wrapped, **place) == KEY


async def test_the_time_limit_covers_the_identity_token(monkeypatch):
    monkeypatch.setattr(master_keys, "KMS_REQUEST_SECONDS", 0.05)

    async def slow_token():
        await asyncio.sleep(5)

    kms = FakeKms()
    with pytest.raises(MasterKeyUnavailable):
        await kms.master_key(access_token=slow_token).unwrap(
            wrapped_key=b"wrapped", **_place()
        )
    assert kms.calls == []


def _wrapped(error, cause):
    error.__cause__ = cause
    return error


class _Answer:
    def __init__(self, status):
        self.status = status


@pytest.mark.parametrize(
    "error, expected",
    [
        (TransportError("Metadata server unavailable"), MasterKeyUnavailable),
        (
            _wrapped(RefreshError("x"), TransportError("unavailable")),
            MasterKeyUnavailable,
        ),
        (TransportError("failed", _Answer(503)), MasterKeyUnavailable),
        (RefreshError("x", retryable=True), MasterKeyUnavailable),
        (TransportError("failed", _Answer(403)), MasterKeyRefused),
        (
            _wrapped(RefreshError("x"), TransportError("x", _Answer(404))),
            MasterKeyRefused,
        ),
        (RefreshError("the identity is disabled"), MasterKeyRefused),
        (DefaultCredentialsError("no identity"), MasterKeyRefused),
    ],
)
async def test_what_each_failure_of_the_identity_token_means(error, expected):
    async def token():
        raise error

    with pytest.raises(expected):
        await (
            FakeKms()
            .master_key(access_token=token)
            .unwrap(wrapped_key=b"wrapped", **_place())
        )


async def test_callers_share_one_token_refresh(monkeypatch):
    token = master_keys.GoogleAccessToken()
    refreshes = []

    class Credentials:
        valid = False
        token = "the-token"

    def refresh():
        refreshes.append(1)
        token._credentials = Credentials()
        Credentials.valid = True

    monkeypatch.setattr(token, "_refresh_now", refresh)
    assert set(await asyncio.gather(*(token.get() for _ in range(5)))) == {"the-token"}
    assert len(refreshes) == 1


@pytest.mark.parametrize(
    "name",
    [
        "my-key",
        KMS_NAME + "/cryptoKeyVersions/1",
        KMS_NAME + "\n",
        KMS_NAME + ":decrypt",
        "https://example.com/" + KMS_NAME,
        "projects/p/locations/l/keyRings/../cryptoKeys/k",
    ],
)
def test_a_name_that_is_no_kms_key_is_refused(name, monkeypatch):
    refusals = []
    monkeypatch.setattr(master_keys, "log_refusal", refusals.append)
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_SECRETS_KMS_KEY_NAME"):
        KmsMasterKey(name=name)
    assert len(refusals) == 1 and name not in refusals[0]


async def test_each_request_to_kms_writes_one_log_line_without_a_key(monkeypatch):
    lines = []

    class Log:
        def info(self, message, **fields):
            lines.append((message, fields))

        def warning(self, message, **fields):
            lines.append((message, fields))

    monkeypatch.setattr(master_keys, "log", Log())
    monkeypatch.setattr(security_log, "_workload", "worker-queues")
    kms = FakeKms()
    master, place = kms.master_key(), _place()
    wrapped = await master.wrap(key=KEY, **place)
    await master.unwrap(wrapped_key=wrapped, **place)
    kms.failure = _status(503)
    with pytest.raises(MasterKeyUnavailable):
        await master.unwrap(wrapped_key=wrapped, **place)

    assert len(lines) == len(kms.calls) == 4
    assert [fields["result"] for _, fields in lines] == [
        "ok",
        "ok",
        "unavailable",
        "unavailable",
    ]
    for _, fields in lines:
        assert fields["organization_id"] == str(place["organization_id"])
        assert fields["data_key_id"] == str(place["data_key_id"])
        assert fields["workload"] == "worker-queues"
        assert fields["duration_ms"] >= 0
    text = json.dumps(lines)
    for secret in (KEY, wrapped):
        assert base64.b64encode(secret).decode() not in text
        assert secret.hex() not in text
    assert "fake-token" not in text
