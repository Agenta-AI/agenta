"""A stand-in for Google Cloud KMS, behind `httpx.MockTransport`.

It keeps the documented REST contract that the client relies on: base64 fields, CRC-32C as
decimal text, the additional authenticated data, and 400 for a ciphertext that does not
open. It says nothing about the real service: its rights, its limits or its timing."""

import base64
import json
import os
from types import SimpleNamespace
from typing import Any, Callable, List, Optional

import httpx
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from oss.src.core.secrets.master_keys import KmsMasterKey, _crc32c

KMS_NAME = "projects/test/locations/global/keyRings/ring/cryptoKeys/secrets"


async def _token() -> str:
    return "fake-token"


def kms_error(code: int, status: str) -> Callable:
    """An answer with the error body that Google Cloud APIs use."""
    return lambda _request: httpx.Response(
        code, json={"error": {"code": code, "status": status}}
    )


class FakeKms:
    def __init__(self, name: str = KMS_NAME):
        self.name = name
        self.calls: List[Any] = []
        # A function of the request that answers or raises instead. None passes.
        self.failure: Optional[Callable] = None
        self.change_answer: dict = {}
        self._key = AESGCM(os.urandom(32))

    def master_key(self, *, access_token=_token):
        return KmsMasterKey(
            name=self.name,
            access_token=access_token,
            transport=httpx.MockTransport(self._answer),
        )

    def _answer(self, request: httpx.Request) -> httpx.Response:
        path, operation = str(request.url).rsplit(":", 1)
        assert path == f"https://cloudkms.googleapis.com/v1/{self.name}"
        self.calls.append(SimpleNamespace(operation=operation, headers=request.headers))
        if self.failure is not None:
            failed = self.failure(request)
            if failed is not None:
                return failed

        body = json.loads(request.content)
        aad = self._field(body, "additionalAuthenticatedData")
        if operation == "encrypt":
            nonce = os.urandom(12)
            sealed = nonce + self._key.encrypt(
                nonce, self._field(body, "plaintext"), aad
            )
            answer = {
                "name": f"{self.name}/cryptoKeyVersions/1",
                "ciphertext": base64.b64encode(sealed).decode(),
                "ciphertextCrc32c": _crc32c(sealed),
                "verifiedPlaintextCrc32c": True,
                "verifiedAdditionalAuthenticatedDataCrc32c": True,
            }
        else:
            sealed = self._field(body, "ciphertext")
            try:
                plain = self._key.decrypt(sealed[:12], sealed[12:], aad)
            except (InvalidTag, ValueError):
                return kms_error(400, "INVALID_ARGUMENT")(request)
            answer = {
                "plaintext": base64.b64encode(plain).decode(),
                "plaintextCrc32c": _crc32c(plain),
            }
        answer.update(self.change_answer)
        return httpx.Response(
            200, json={k: v for k, v in answer.items() if v is not None}
        )

    @staticmethod
    def _field(body: dict, name: str) -> bytes:
        value = base64.b64decode(body[name])
        assert body[f"{name}Crc32c"] == _crc32c(value)
        return value
