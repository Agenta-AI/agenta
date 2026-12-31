"""A stored `(api_key, K)` principal whose key is marked deleted is not active, so
work that runs as that key (schedules, subscriptions, channel turns) stops."""

import uuid
from types import SimpleNamespace

import pytest

from oss.src.dbs.postgres.access.mappings import map_api_key_dbe_to_principal_record


def _row(*, key_live, service_account_id=None):
    return SimpleNamespace(
        id=uuid.uuid4(),
        project_id=uuid.uuid4(),
        created_by_id=uuid.uuid4(),
        expiration_date=None,
        key_live=key_live,
        creator_exists=True,
        service_account_id=service_account_id,
        account_role="editor",
        account_live=True,
        organization_id=uuid.uuid4(),
    )


@pytest.mark.parametrize("service_account_id", [None, uuid.uuid4()])
def test_a_live_key_is_active(service_account_id):
    record = map_api_key_dbe_to_principal_record(
        _row(key_live=True, service_account_id=service_account_id)
    )

    assert record.is_active


@pytest.mark.parametrize("service_account_id", [None, uuid.uuid4()])
def test_a_key_marked_deleted_is_not_active(service_account_id):
    record = map_api_key_dbe_to_principal_record(
        _row(key_live=False, service_account_id=service_account_id)
    )

    assert not record.is_active
