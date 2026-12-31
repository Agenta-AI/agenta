"""`AccessService` for service accounts (`service-identity`): a member of its own project
only, with its stored role and no shortcut, and stored `(api_key, K)` references that
resolve through the key."""

from uuid import uuid4

import pytest

import oss.src.core.memberships.service as memberships_module
from oss.src.core.access.dtos import DecisionReason, PrincipalKind, PrincipalRef
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.principals import (
    _ANSWERING_CREDENTIAL_KINDS,
    approval_from_request,
)
from oss.src.core.access.dtos import RequestCredentialKind
from oss.src.utils.env import env
from oss.tests.pytest.unit.access.test_decide import _World
from oss.tests.pytest.utils.cache import FakeCache


@pytest.fixture
def fake_cache(monkeypatch):
    monkeypatch.setattr(env.agenta.api.caching, "enabled", True, raising=False)
    return FakeCache().install(monkeypatch, memberships_module)


def _account(world, role="editor", **kw):
    ref = world.principals.service_account(
        project_id=world.project_id,
        organization_id=world.organization_id,
        role=role,
        **kw,
    )
    return ref, world.principals.records[ref]


async def _decide(world, principal, action, *, project_id=None, authority=True):
    project_id = project_id or world.project_id
    return await world.service.decide(
        authority=(
            world.authority(principal, project_id=project_id) if authority else None
        ),
        principal=principal,
        action=action,
        project_id=project_id,
    )


async def test_own_role_allows_and_refuses(fake_cache):
    world = _World()
    viewer, _ = _account(world, role="viewer")

    allowed = await _decide(world, viewer, Permission.VIEW_APPLICATIONS)
    assert (allowed.allowed, allowed.reason) == (True, DecisionReason.ROLE)

    denied = await _decide(world, viewer, Permission.EDIT_WORKFLOWS)
    assert (denied.allowed, denied.reason) == (
        False,
        DecisionReason.MISSING_CAPABILITY,
    )


async def test_reads_no_membership(fake_cache):
    world = _World()
    editor, _ = _account(world)

    decision = await _decide(world, editor, Permission.EDIT_WORKFLOWS)

    assert decision.allowed
    # Nothing in the membership tables names the account, yet it is a member.
    assert all(m.user_id != editor.id for m in world.memberships_dao.project_members)


async def test_admin_role_is_no_owner_shortcut(fake_cache):
    world = _World()
    admin, _ = _account(world, role="admin")

    decision = await _decide(world, admin, Permission.DELETE_WORKSPACE)

    assert (decision.allowed, decision.reason) == (
        False,
        DecisionReason.MISSING_CAPABILITY,
    )


async def test_other_project_is_refused(fake_cache):
    world = _World()
    editor, _ = _account(world)
    other = world.add_project()

    with_authority = await _decide(
        world, editor, Permission.VIEW_APPLICATIONS, project_id=other.project_id
    )
    without_authority = await _decide(
        world,
        editor,
        Permission.VIEW_APPLICATIONS,
        project_id=other.project_id,
        authority=False,
    )

    assert not with_authority.allowed
    assert (without_authority.allowed, without_authority.reason) == (
        False,
        DecisionReason.NOT_MEMBER,
    )


async def test_deleted_account_is_principal_inactive(fake_cache):
    world = _World()
    deleted, _ = _account(world, is_active=False)

    decision = await _decide(world, deleted, Permission.VIEW_APPLICATIONS)

    assert (decision.allowed, decision.reason) == (
        False,
        DecisionReason.PRINCIPAL_INACTIVE,
    )


async def test_unknown_account_is_principal_inactive(fake_cache):
    world = _World()
    unknown = PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=uuid4())

    decision = await _decide(world, unknown, Permission.VIEW_APPLICATIONS)

    assert decision.reason == DecisionReason.PRINCIPAL_INACTIVE


async def test_role_change_applies_after_the_record_is_cleared(fake_cache):
    world = _World()
    account, record = _account(world, role="editor")
    assert (await _decide(world, account, Permission.EDIT_WORKFLOWS)).allowed

    world.principals.add(record.model_copy(update={"role": "viewer"}))
    await world.service.invalidate_principal(principal=account)

    assert not (await _decide(world, account, Permission.EDIT_WORKFLOWS)).allowed


async def test_acting_user_is_the_account(fake_cache):
    world = _World()
    account, _ = _account(world)

    acting = await world.service.acting_user_id(authority=world.authority(account))

    assert acting == account.id


async def test_old_reference_of_a_converted_key_acts_as_the_account(fake_cache):
    world = _World()
    creator = uuid4()
    world.member(creator, role="owner")
    _, record = _account(world, role="viewer")
    reference = world.principals.service_key_reference(account=record)

    decision = await _decide(world, reference, Permission.EDIT_WORKFLOWS)

    # The account's role, not its creator's owner role.
    assert (decision.allowed, decision.reason) == (
        False,
        DecisionReason.MISSING_CAPABILITY,
    )
    assert (await _decide(world, reference, Permission.VIEW_APPLICATIONS)).allowed


async def test_old_reference_of_a_deleted_account_is_inactive(fake_cache):
    world = _World()
    _, record = _account(world, is_active=False)
    reference = world.principals.service_key_reference(account=record)

    decision = await _decide(world, reference, Permission.VIEW_APPLICATIONS)

    assert decision.reason == DecisionReason.PRINCIPAL_INACTIVE


async def test_old_reference_of_a_personal_key_acts_as_its_creator(fake_cache):
    world = _World()
    creator = uuid4()
    world.member(creator, role="editor")
    reference = world.principals.api_key(
        project_id=world.project_id, created_by_id=creator
    )

    assert (await _decide(world, reference, Permission.EDIT_WORKFLOWS)).allowed
    world.set_role(creator, "viewer")
    await memberships_module.invalidate_access_caches(
        user_ids=[creator], project_ids=[world.project_id]
    )
    assert not (await _decide(world, reference, Permission.EDIT_WORKFLOWS)).allowed


async def test_old_reference_of_a_deleted_key_is_inactive(fake_cache):
    world = _World()
    reference = PrincipalRef(kind=PrincipalKind.API_KEY, id=uuid4())

    decision = await _decide(world, reference, Permission.VIEW_APPLICATIONS)

    assert decision.reason == DecisionReason.PRINCIPAL_INACTIVE


def test_a_service_key_answer_may_approve():
    account = PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=uuid4())

    approval = approval_from_request(
        principal=account,
        credential_kind=RequestCredentialKind.API_KEY,
        user_id=account.id,
    )

    assert RequestCredentialKind.API_KEY in _ANSWERING_CREDENTIAL_KINDS
    assert approval.is_run_credential is False
    assert approval.principal == account
    assert approval.user_id == account.id


# -- channel bindings a service account created -----------------------------------------


def _binding(world, *, role):
    account = uuid4()
    return world.principals.installation(
        project_id=world.project_id,
        created_by_id=account,
        creator_account_role=role,
        organization_id=world.organization_id,
    )


async def _decide_turn(world, binding, action, *, linked_user_id=None):
    return await world.service.decide(
        authority=world.authority(binding, linked_user_id=linked_user_id),
        principal=binding,
        action=action,
        project_id=world.project_id,
    )


async def test_unlinked_sender_uses_the_accounts_role(fake_cache):
    world = _World()
    viewer_binding = _binding(world, role="viewer")
    editor_binding = _binding(world, role="editor")

    assert (
        await _decide_turn(world, viewer_binding, Permission.VIEW_APPLICATIONS)
    ).allowed
    assert not (
        await _decide_turn(world, viewer_binding, Permission.EDIT_WORKFLOWS)
    ).allowed
    assert (
        await _decide_turn(world, editor_binding, Permission.EDIT_WORKFLOWS)
    ).allowed


async def test_linked_sender_keeps_their_own_role(fake_cache):
    world = _World()
    viewer = uuid4()
    world.member(viewer, role="viewer")
    editor_binding = _binding(world, role="editor")

    decision = await _decide_turn(
        world, editor_binding, Permission.EDIT_WORKFLOWS, linked_user_id=viewer
    )

    assert (decision.allowed, decision.reason) == (
        False,
        DecisionReason.MISSING_CAPABILITY,
    )


async def test_deleted_account_refuses_an_unlinked_sender(fake_cache):
    """A deleted account gives the binding no role: the creator id reads no
    membership, as for a removed member."""
    world = _World()
    binding = _binding(world, role=None)

    decision = await _decide_turn(world, binding, Permission.VIEW_APPLICATIONS)

    assert (decision.allowed, decision.reason) == (False, DecisionReason.NOT_MEMBER)
