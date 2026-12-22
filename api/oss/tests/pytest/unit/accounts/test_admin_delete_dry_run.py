"""A dry run of `DELETE /admin/accounts/` reads no user by e-mail."""

from types import SimpleNamespace
from uuid import uuid4

import pytest

import oss.src.core.accounts.service as accounts_service_module
from oss.src.core.accounts.dtos import AdminAccountsDelete, AdminAccountsDeleteTarget
from oss.src.core.accounts.errors import AdminValidationError
from oss.src.core.accounts.service import PlatformAdminAccountsService


@pytest.fixture
def reads(monkeypatch):
    calls = []

    async def _user_by_email(email):
        calls.append(("user_by_email", email))
        return SimpleNamespace(id=uuid4())

    async def _orgs_owned_by_user(user_id):
        calls.append(("orgs_owned_by_user", user_id))
        return [SimpleNamespace(id=uuid4())]

    async def _batch(**_kwargs):
        raise AssertionError("a dry run deletes nothing")

    monkeypatch.setattr(
        accounts_service_module, "_db_get_user_by_email", _user_by_email
    )
    monkeypatch.setattr(
        accounts_service_module, "_db_get_orgs_owned_by_user", _orgs_owned_by_user
    )
    monkeypatch.setattr(accounts_service_module, "_db_delete_accounts_batch", _batch)
    return calls


@pytest.mark.parametrize("dry_run", [True, None])
async def test_a_dry_run_by_email_is_refused_before_any_read(
    reads, dry_run, monkeypatch
):
    # `dry_run` defaults to true, so a request that leaves it out is a dry run too.
    fields = {} if dry_run is None else {"dry_run": dry_run}
    dto = AdminAccountsDelete(
        target=AdminAccountsDeleteTarget(user_emails=["person@example.test"]),
        **fields,
    )

    warnings = []

    class _Log:
        def warning(self, _message, **fields):
            warnings.append(fields)

        def __getattr__(self, _level):
            return lambda *_args, **_kwargs: None

    monkeypatch.setattr(accounts_service_module, "log", _Log())

    with pytest.raises(AdminValidationError):
        await PlatformAdminAccountsService().delete_accounts(dto=dto)

    assert reads == []
    # The refusal is logged, without the address.
    [fields] = warnings
    assert fields["reason"] == "email_selectors"
    assert "person@example.test" not in repr(fields)


async def test_a_dry_run_by_user_id_still_previews_the_owned_organizations(reads):
    user_id = uuid4()
    dto = AdminAccountsDelete(
        target=AdminAccountsDeleteTarget(user_ids=[str(user_id)]),
        dry_run=True,
    )

    result = await PlatformAdminAccountsService().delete_accounts(dto=dto)

    assert result.dry_run is True
    assert [entity.id for entity in result.deleted.users] == [str(user_id)]
    assert len(result.deleted.organizations) == 1
    assert reads == [("orgs_owned_by_user", user_id)]
