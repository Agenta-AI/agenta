"""Who typed a stored secret value, and where a caller may send it.

`value_set_by` rides inside the encrypted data JSON like `write_only`, is set only when a
caller typed every part of the value, and is never in a response. `may_send_secret_to`
lets a caller send a stored value only where they could know it already.
"""

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import uuid4

import pytest

from oss.src.core.secrets.dtos import (
    CreateSecretDTO,
    SecretResponseDTO,
    UpdateSecretDTO,
)
from oss.src.core.secrets.redaction import redact_secret_response
from oss.src.core.secrets.services import VaultService, may_send_secret_to
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.secrets.mappings import (
    map_secrets_dbe_to_dto,
    map_secrets_dto_to_dbe,
    map_secrets_dto_to_dbe_update,
)


WRITER = uuid4()
OTHER = uuid4()
URL = "https://gateway.example.com/v1"


def _gateway(key="gw-test-key", extras=None):
    provider = {"url": URL, "extras": extras or {}}
    if key is not None:
        provider["key"] = key
    return {
        "kind": "custom_provider",
        "data": {"kind": "custom", "provider": provider, "models": [{"slug": "m"}]},
    }


def _stored(secret, *, value_set_by=WRITER):
    dbe = map_secrets_dto_to_dbe(
        project_id=uuid4(),
        organization_id=None,
        secret_dto=CreateSecretDTO(header={"name": "gateway"}, secret=secret),
        value_set_by=value_set_by,
    )
    dbe.kind = secret["kind"]
    return dbe


def _read(dbe) -> SecretResponseDTO:
    return map_secrets_dbe_to_dto(secrets_dbe=dbe)


def _update(dbe, secret, *, user_id):
    map_secrets_dto_to_dbe_update(
        secrets_dbe=dbe,
        update_secret_dto=UpdateSecretDTO(secret=secret),
        user_id=user_id,
    )


def test_the_creator_of_a_value_is_its_writer():
    assert _read(_stored(_gateway())).value_set_by == WRITER


def test_a_secret_with_no_value_has_no_writer():
    assert _read(_stored(_gateway(key=None))).value_set_by is None


def test_the_writer_is_never_in_a_response():
    public = redact_secret_response(_read(_stored(_gateway())))

    assert "value_set_by" not in public.model_dump()
    assert str(WRITER) not in public.model_dump_json()


def test_a_replaced_value_belongs_to_the_caller_who_replaced_it():
    dbe = _stored(_gateway())

    _update(dbe, _gateway(key="gw-new-key"), user_id=OTHER)

    assert _read(dbe).value_set_by == OTHER


def test_an_update_that_keeps_the_value_keeps_its_writer():
    dbe = _stored(_gateway())

    # The service carries an omitted key over, so the mapping sees the stored value.
    _update(dbe, _gateway(key="gw-test-key"), user_id=OTHER)

    assert _read(dbe).value_set_by == WRITER


def test_a_value_that_keeps_part_of_the_stored_one_has_no_writer():
    dbe = _stored(_gateway(extras={"api_key": "extra-key-123456"}))

    _update(
        dbe,
        _gateway(key="gw-new-key", extras={"api_key": "extra-key-123456"}),
        user_id=OTHER,
    )

    assert _read(dbe).value_set_by is None


def test_a_header_only_update_keeps_the_writer():
    dbe = _stored(_gateway())
    # A row stored before the write-only mark: a header-only update rewrites its data.
    data = json.loads(dbe.data)
    data.pop("write_only")
    dbe.data = json.dumps(data)

    map_secrets_dto_to_dbe_update(
        secrets_dbe=dbe,
        update_secret_dto=UpdateSecretDTO(header={"name": "renamed"}),
        user_id=OTHER,
    )

    assert _read(dbe).value_set_by == WRITER


class _Session:
    async def execute(self, *_args):
        # The look for the organization's data key finds nothing.
        return SimpleNamespace(first=lambda: None)

    def add(self, row):
        self.row = row

    async def commit(self):
        pass


class _Engine:
    @asynccontextmanager
    async def session(self):
        yield _Session()


@pytest.mark.asyncio
async def test_the_vault_records_the_caller_who_created_a_value():
    service = VaultService(SecretsDAO(engine=_Engine()))

    created = await service.create_secret(
        project_id=uuid4(),
        create_secret_dto=CreateSecretDTO(
            header={"name": "gateway"}, secret=_gateway()
        ),
        user_id=WRITER,
    )

    assert created.value_set_by == WRITER


def _secret(*, write_only=True, value_set_by=WRITER, url=None):
    return SimpleNamespace(
        write_only=write_only,
        value_set_by=value_set_by,
        data=SimpleNamespace(provider=SimpleNamespace(url=url)),
    )


@pytest.mark.parametrize(
    "secret, user_id, can_view_secrets, allowed",
    [
        # Readable or not, the permission to view secrets sends nothing: no read
        # returns a stored value.
        (_secret(write_only=False), OTHER, True, False),
        (_secret(write_only=False), OTHER, False, False),
        (_secret(write_only=False), WRITER, False, True),
        # Write-only: only its writer.
        (_secret(), WRITER, False, True),
        (_secret(), OTHER, True, False),
        (_secret(value_set_by=None), None, True, False),
        # The address it was saved with.
        (_secret(url=URL + "/"), OTHER, False, True),
        (_secret(url="https://other.example.com/v1"), OTHER, False, False),
    ],
)
def test_a_value_goes_only_where_the_caller_could_know_it(
    secret, user_id, can_view_secrets, allowed
):
    assert (
        may_send_secret_to(
            secret, url=URL, user_id=user_id, can_view_secrets=can_view_secrets
        )
        is allowed
    )
