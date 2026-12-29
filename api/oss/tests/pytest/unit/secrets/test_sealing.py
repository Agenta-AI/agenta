"""The stored format of a secret and of a data key: the two fixed vectors, and the place
that each value is bound to."""

from dataclasses import replace
from uuid import UUID, uuid4

import pytest

from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind
from oss.src.core.secrets.sealing import (
    DataKey,
    close_value,
    data_key_aad,
    open_value,
    unseal,
)
from oss.src.core.secrets.types import SecretDoesNotOpen

ORGANIZATION = UUID("018f0000-0000-7000-8000-000000000001")
SECRET = UUID("018f0000-0000-7000-8000-000000000002")
PROJECT = UUID("018f0000-0000-7000-8000-000000000003")
DATA_KEY = UUID("018f0000-0000-7000-8000-000000000004")
USER = UUID("018F0000-0000-7000-8000-00000000000A")

KEY = DataKey(id=DATA_KEY, organization_id=ORGANIZATION, key=bytes(range(32)))
VALUE = '{"provider": {"key": "example"}}'


def _project(id=PROJECT):
    return SecretOwner(kind=SecretOwnerKind.PROJECT, id=id)


def _organization(id=ORGANIZATION):
    return SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=id)


def _user(id=USER, organization_id=ORGANIZATION):
    return SecretOwner.for_user(organization_id=organization_id, user_id=id)


# Made with nonce 00..0b, outside of this code. A change of one of these texts makes every
# stored value unreadable.
VALUE_VECTORS = [
    (
        _project(),
        "000102030405060708090a0b3c20a669aa93ab7fe833b5b191925a06e6afa50e"
        "d0593a04590a95e9784b7dcfcfbdfff5c0e642be2a5695428b55c8a3",
    ),
    (
        _organization(),
        "000102030405060708090a0b3c20a669aa93ab7fe833b5b191925a06e6afa50e"
        "d0593a04590a95e9784b7dcfa0bb1dee29616c90baf23527f740b539",
    ),
    (
        _user(),
        "000102030405060708090a0b3c20a669aa93ab7fe833b5b191925a06e6afa50e"
        "d0593a04590a95e9784b7dcfc8d26428643580c1fe49f3a09d545c69",
    ),
]
WRAPPED_VECTOR = (
    "000102030405060708090a0b6723f438e1c0e43ca568bda09dc45642b3e7b507"
    "c44e694b005edfbe21543e8de893d159ece0bc25b8c3e0ebb8fd7608"
)


@pytest.mark.parametrize("owner, sealed", VALUE_VECTORS)
def test_a_stored_value_of_the_fixed_format_opens(owner, sealed):
    assert (
        open_value(
            data_key=KEY,
            secret_id=SECRET,
            owner=owner,
            kind=SecretKind.PROVIDER_KEY,
            sealed=bytes.fromhex(sealed),
        )
        == VALUE
    )


def test_a_wrapped_data_key_of_the_fixed_format_opens():
    assert unseal(
        key=bytes(range(32)),
        sealed=bytes.fromhex(WRAPPED_VECTOR),
        aad=data_key_aad(organization_id=ORGANIZATION, data_key_id=DATA_KEY),
    ) == bytes(range(32, 64))


OWNERS = [_project(), _organization(), _user()]


@pytest.mark.parametrize("owner", OWNERS)
def test_a_value_opens_only_at_its_own_place(owner):
    place = dict(
        data_key=KEY, secret_id=SECRET, owner=owner, kind=SecretKind.PROVIDER_KEY
    )
    sealed = close_value(**place, value=VALUE)
    assert open_value(**place, sealed=sealed) == VALUE
    assert VALUE.encode() not in sealed

    other_places = [
        {"secret_id": uuid4()},
        {"kind": SecretKind.CUSTOM_SECRET},
        {"data_key": replace(KEY, key=bytes(32))},
        {"data_key": replace(KEY, organization_id=uuid4())},
        {"owner": _project(uuid4())},
        {"owner": _organization(uuid4())},
        {"owner": _user(uuid4())},
        {"owner": _user(organization_id=uuid4())},
        *({"owner": other} for other in OWNERS if other != owner),
    ]
    for other in other_places:
        with pytest.raises(SecretDoesNotOpen):
            open_value(**{**place, **other}, sealed=sealed)


@pytest.mark.parametrize("sealed", [b"", b"short", bytes(12), bytes(60)])
def test_bytes_that_are_no_sealed_value_do_not_open(sealed):
    with pytest.raises(SecretDoesNotOpen):
        open_value(
            data_key=KEY,
            secret_id=SECRET,
            owner=_project(),
            kind=SecretKind.PROVIDER_KEY,
            sealed=sealed,
        )


def test_the_same_value_is_never_sealed_the_same_way_twice():
    place = dict(
        data_key=KEY, secret_id=SECRET, owner=_project(), kind=SecretKind.PROVIDER_KEY
    )
    assert close_value(**place, value=VALUE) != close_value(**place, value=VALUE)


def test_a_data_key_does_not_show_its_bytes():
    assert "key=" not in repr(KEY).replace("data_key", "")
