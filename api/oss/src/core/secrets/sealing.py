"""The new format of a stored secret: AES-256-GCM, bound to its place.

A sealed value is a 12-byte random nonce, then the ciphertext with its tag. The additional
authenticated data (AAD) names where the value belongs, so a value that is copied to
another row does not open. Both AAD texts are part of the stored format: a change makes
every stored value unreadable.
"""

import os
from dataclasses import dataclass, field
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind
from oss.src.core.secrets.types import SecretDoesNotOpen

KEY_BYTES = 32
_NONCE_BYTES = 12


@dataclass(frozen=True)
class DataKey:
    """An unwrapped data key. It stays in process memory."""

    id: UUID
    organization_id: UUID
    key: bytes = field(repr=False)


def data_key_aad(*, organization_id: UUID, data_key_id: UUID) -> bytes:
    return f"agenta:data-key:v1|{organization_id}|{data_key_id}".encode()


def _value_aad(
    *, organization_id: UUID, secret_id: UUID, owner: SecretOwner, kind: SecretKind
) -> bytes:
    if owner.kind == SecretOwnerKind.PROJECT:
        owner_text = f"project:{owner.id}"
    elif owner.kind == SecretOwnerKind.USER:
        owner_text = f"user:{owner.id}"
    else:
        owner_text = "organization"
    return (
        f"agenta:secret:v1|{organization_id}|{secret_id}|{owner_text}"
        f"|{SecretKind(kind).value}"
    ).encode()


def seal(*, key: bytes, plaintext: bytes, aad: bytes) -> bytes:
    nonce = os.urandom(_NONCE_BYTES)
    return nonce + AESGCM(key).encrypt(nonce, plaintext, aad)


def unseal(*, key: bytes, sealed: bytes, aad: bytes) -> bytes:
    try:
        return AESGCM(key).decrypt(sealed[:_NONCE_BYTES], sealed[_NONCE_BYTES:], aad)
    except (InvalidTag, ValueError):
        raise SecretDoesNotOpen() from None


def _check_owner(*, data_key: DataKey, owner: SecretOwner) -> None:
    """An organization or a person names the organization. The caller checks the
    organization of a project, which only the database knows."""
    organization_id = {
        SecretOwnerKind.ORGANIZATION: owner.id,
        SecretOwnerKind.USER: owner.organization_id,
        SecretOwnerKind.PROJECT: data_key.organization_id,
    }[owner.kind]
    if organization_id != data_key.organization_id:
        raise SecretDoesNotOpen()


def close_value(
    *,
    data_key: DataKey,
    secret_id: UUID,
    owner: SecretOwner,
    kind: SecretKind,
    value: str,
) -> bytes:
    """Encrypt the JSON of a stored secret for its row."""
    _check_owner(data_key=data_key, owner=owner)
    return seal(
        key=data_key.key,
        plaintext=value.encode(),
        aad=_value_aad(
            organization_id=data_key.organization_id,
            secret_id=secret_id,
            owner=owner,
            kind=kind,
        ),
    )


def open_value(
    *,
    data_key: DataKey,
    secret_id: UUID,
    owner: SecretOwner,
    kind: SecretKind,
    sealed: bytes,
) -> str:
    """Decrypt the JSON of a stored secret. `owner` comes from the request of the caller,
    never from the row."""
    _check_owner(data_key=data_key, owner=owner)
    return unseal(
        key=data_key.key,
        sealed=sealed,
        aad=_value_aad(
            organization_id=data_key.organization_id,
            secret_id=secret_id,
            owner=owner,
            kind=kind,
        ),
    ).decode()
