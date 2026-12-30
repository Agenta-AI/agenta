"""Test helpers for the run principal (M2): envelopes, request access, an in-memory
principals DAO, and the API-key-with-missing-creator fixture."""

from contextlib import contextmanager
from typing import Dict, List, Optional
from uuid import UUID, uuid4

from oss.src.core.access.interfaces import PrincipalsDAOInterface
from oss.src.core.access.dtos import (
    PrincipalRecord,
    PrincipalKind,
    PrincipalRef,
    RequestAccess,
    RequestCredentialKind,
    RunApproval,
    RunAuthority,
    RunContext,
    RunDeadline,
    RunEnvelope,
    RunOrigin,
    RunSender,
)


_DEFAULT = object()


def make_envelope(
    *,
    kind: str = "human",
    principal_id: Optional[UUID] = None,
    origin: str = "web",
    origin_id: Optional[str] = None,
    run_id: Optional[str] = None,
    parent_run_id: Optional[str] = None,
    sender=_DEFAULT,
    approved_by: Optional[RunApproval] = None,
    project_id: Optional[UUID] = None,
    organization_id: Optional[UUID] = None,
    linked_user_id: Optional[UUID] = None,
) -> RunEnvelope:
    principal_id = principal_id or uuid4()
    if sender is _DEFAULT:
        sender = (
            RunSender(user_id=principal_id)
            if PrincipalKind(kind) == PrincipalKind.HUMAN
            else None
        )
    return RunEnvelope(
        authority=RunAuthority(
            principal=PrincipalRef(kind=PrincipalKind(kind), id=principal_id),
            organization_id=organization_id or uuid4(),
            project_id=project_id or uuid4(),
            linked_user_id=linked_user_id,
        ),
        context=RunContext(
            run_id=run_id,
            parent_run_id=parent_run_id,
            origin=RunOrigin(origin),
            origin_id=origin_id,
        ),
        sender=sender,
        approved_by=approved_by,
    )


def make_run_deadline() -> RunDeadline:
    """The deadline of a calling run, for tests that do not check it."""
    return RunDeadline(at=2_000_000_000, signing_key_id="secret-token-1")


def make_request_access(
    *,
    envelope: RunEnvelope,
    credential_kind: str,
    acting_user_id: Optional[UUID] = None,
) -> RequestAccess:
    kind = RequestCredentialKind(credential_kind)
    authority = envelope.authority
    if acting_user_id is None:
        if authority.principal.kind == PrincipalKind.HUMAN:
            acting_user_id = authority.principal.id
        else:
            acting_user_id = uuid4()
    return RequestAccess(
        principal=authority.principal,
        authority=authority,
        credential_kind=kind,
        acting_user_id=acting_user_id,
        envelope=envelope if kind == RequestCredentialKind.RUN_CREDENTIAL else None,
    )


class InMemoryPrincipalsDAO(PrincipalsDAOInterface):
    """`PrincipalsDAOInterface` over a dict of records. `reads` lists every call."""

    def __init__(self, records: Optional[Dict[PrincipalRef, PrincipalRecord]] = None):
        self.records: Dict[PrincipalRef, PrincipalRecord] = dict(records or {})
        self.reads: List[PrincipalRef] = []
        self.invalidated: List[PrincipalRef] = []

    def add(self, record: PrincipalRecord) -> PrincipalRecord:
        self.records[record.principal] = record
        return record

    def human(self, user_id: UUID) -> PrincipalRef:
        ref = PrincipalRef(kind=PrincipalKind.HUMAN, id=user_id)
        self.add(PrincipalRecord(principal=ref, acting_user_id=user_id, is_active=True))
        return ref

    def api_key(
        self,
        *,
        project_id: UUID,
        created_by_id: Optional[UUID],
        is_active: bool = True,
        expires_at=None,
        key_id: Optional[UUID] = None,
    ) -> PrincipalRef:
        ref = PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id or uuid4())
        self.add(
            PrincipalRecord(
                principal=ref,
                project_id=project_id,
                acting_user_id=created_by_id,
                is_active=is_active,
                expires_at=expires_at,
            )
        )
        return ref

    def service_account(
        self,
        *,
        project_id: UUID,
        organization_id: UUID,
        role: str,
        is_active: bool = True,
        service_account_id: Optional[UUID] = None,
    ) -> PrincipalRef:
        ref = PrincipalRef(
            kind=PrincipalKind.SERVICE_ACCOUNT, id=service_account_id or uuid4()
        )
        self.add(
            PrincipalRecord(
                principal=ref,
                project_id=project_id,
                acting_user_id=ref.id,
                is_active=is_active,
                role=role,
                organization_id=organization_id,
            )
        )
        return ref

    def service_key_reference(
        self,
        *,
        account: PrincipalRecord,
        key_id: Optional[UUID] = None,
    ) -> PrincipalRef:
        """A stored `(api_key, K)` reference to a key of a service account, as
        `PrincipalsDAO` maps it."""

        ref = PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id or uuid4())
        self.add(account.model_copy(update={"principal": ref}))
        return ref

    def installation(
        self,
        *,
        project_id: UUID,
        created_by_id: Optional[UUID],
        is_active: bool = True,
        binding_id: Optional[UUID] = None,
        creator_account_role: Optional[str] = None,
        organization_id: Optional[UUID] = None,
    ) -> PrincipalRef:
        """A binding; `creator_account_role` when a live service account created it
        (as `PrincipalsDAO` maps it)."""
        ref = PrincipalRef(kind=PrincipalKind.INSTALLATION, id=binding_id or uuid4())
        self.add(
            PrincipalRecord(
                principal=ref,
                project_id=project_id,
                acting_user_id=created_by_id,
                is_active=is_active,
                role=creator_account_role,
                organization_id=organization_id if creator_account_role else None,
            )
        )
        return ref

    async def fetch_principal(
        self, *, principal: PrincipalRef
    ) -> Optional[PrincipalRecord]:
        self.reads.append(principal)
        return self.records.get(principal)

    async def invalidate_principal(self, *, principal: PrincipalRef) -> Optional[bool]:
        self.invalidated.append(principal)
        return True


async def seed_api_key_with_missing_creator(*, project_id: UUID) -> UUID:
    """Insert an API key whose `created_by_id` is a random id with no `users` row (the
    production shape). Returns the key id. The caller deletes it."""

    from sqlalchemy import text  # noqa: PLC0415

    from oss.src.dbs.postgres.shared.engine import (  # noqa: PLC0415
        get_transactions_engine,
    )

    key_id = uuid4()
    async with get_transactions_engine().session() as session:
        await session.execute(
            text(
                "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id,"
                " rate_limit, hidden, created_at, updated_at)"
                " VALUES (:id, :prefix, :hashed, :project_id, :created_by_id, 0, false,"
                " now(), now())"
            ),
            {
                "id": key_id,
                "prefix": f"ghost{key_id.hex[:6]}",
                "hashed": "not-a-real-hash",
                "project_id": project_id,
                "created_by_id": uuid4(),
            },
        )
        await session.commit()
    return key_id


class HumanPrincipalsDAO(PrincipalsDAOInterface):
    """Every human id is an active user; other kinds do not exist. Reads nothing, so a
    test that counts membership statements keeps counting only those."""

    def __init__(self) -> None:
        self.reads: List[PrincipalRef] = []

    async def fetch_principal(
        self, *, principal: PrincipalRef
    ) -> Optional[PrincipalRecord]:
        self.reads.append(principal)
        if principal.kind != PrincipalKind.HUMAN:
            return None
        return PrincipalRecord(
            principal=principal, acting_user_id=principal.id, is_active=True
        )


def envelope_for_claims(
    *,
    user_id=None,
    project_id=None,
    organization_id=None,
) -> RunEnvelope:
    """A human web envelope whose authority matches the given token scope claims
    (`sign_secret_token` refuses an envelope of another organization or project).
    Ids may be UUIDs or UUID strings; a missing one is random."""

    def _uuid(value):
        return UUID(str(value)) if value is not None else uuid4()

    return make_envelope(
        kind="human",
        principal_id=_uuid(user_id),
        project_id=_uuid(project_id),
        organization_id=_uuid(organization_id),
    )


def any_principal() -> PrincipalRef:
    return PrincipalRef(kind=PrincipalKind.HUMAN, id=uuid4())


def any_approval() -> RunApproval:
    user_id = uuid4()
    return RunApproval(
        principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=user_id), user_id=user_id
    )


class AllowingAccessService:
    """A stand-in for `AccessService` in tests of durable-work consumers (channels,
    triggers, evaluations, tools) that are not about the decision itself: every
    decision allows, and every project belongs to a stable organization. Records
    what was asked."""

    def __init__(self, *, organization_id: Optional[UUID] = None) -> None:
        from oss.src.core.access.dtos import Decision, DecisionReason  # noqa: PLC0415

        self._allow = Decision(allowed=True, reason=DecisionReason.ROLE)
        self.organization_id = organization_id or uuid4()
        self.decisions: List[dict] = []
        self.required: List[dict] = []
        self.acting_users: Dict[UUID, UUID] = {}

    async def project_organization_id(self, *, project_id: UUID) -> UUID:
        return self.organization_id

    async def decide(self, **kwargs):
        self.decisions.append(kwargs)
        return self._allow

    async def check_request(self, **kwargs):
        self.decisions.append(kwargs)
        return self._allow

    async def check_eligibility(self, **kwargs):
        self.decisions.append(kwargs)
        return self._allow

    async def check_human(self, **kwargs):
        self.decisions.append(kwargs)
        return self._allow

    async def require(self, **kwargs) -> None:
        self.required.append(kwargs)

    async def acting_user_id(self, *, authority):
        """The linked user, else the principal id (a human acts as itself; tests of
        other kinds that care set `acting_users`)."""

        if authority.linked_user_id is not None:
            return authority.linked_user_id
        return self.acting_users.get(authority.principal.id, authority.principal.id)

    async def invalidate_principal(self, **kwargs) -> None:
        return None

    async def invalidate_principals(self, **kwargs) -> None:
        return None


def register_allowing_access_service(monkeypatch) -> AllowingAccessService:
    import oss.src.core.access.service as access_module  # noqa: PLC0415

    service = AllowingAccessService()
    monkeypatch.setattr(access_module, "_access_service", service)
    return service


class DenyingAccessService(AllowingAccessService):
    """Every recheck is refused with `reason`."""

    def __init__(self, *, reason=None, **kwargs) -> None:
        super().__init__(**kwargs)
        from oss.src.core.access.dtos import Decision, DecisionReason  # noqa: PLC0415

        self._deny = Decision(
            allowed=False, reason=reason or DecisionReason.PRINCIPAL_INACTIVE
        )

    async def decide(self, **kwargs):
        self.decisions.append(kwargs)
        return self._deny

    async def check_request(self, **kwargs):
        self.decisions.append(kwargs)
        return self._deny

    async def check_eligibility(self, **kwargs):
        self.decisions.append(kwargs)
        return self._deny

    async def check_human(self, **kwargs):
        self.decisions.append(kwargs)
        return self._deny

    async def require(self, **kwargs) -> None:
        from oss.src.core.access.types import AccessDenied  # noqa: PLC0415

        self.required.append(kwargs)
        raise AccessDenied(decision=self._deny)


class HumanCheckFromWrapper:
    """An `AccessService` stand-in whose `check_human` answers with an old-style
    `check_action_access(user_uid=, project_id=, permission=)` stub, so tests written
    against the wrapper keep their stub and its call assertions."""

    def __init__(self, check) -> None:
        self._check = check

    async def check_human(self, *, user_id, project_id, action):
        from oss.src.core.access.dtos import Decision, DecisionReason  # noqa: PLC0415

        allowed = await self._check(
            user_uid=str(user_id), project_id=str(project_id), permission=action
        )
        return Decision(
            allowed=bool(allowed),
            reason=DecisionReason.ROLE
            if allowed
            else DecisionReason.MISSING_CAPABILITY,
        )


@contextmanager
def bearer_request_access(user_id: UUID):
    """Run the block as a browser session of `user_id` (the request access the auth
    middleware sets), for code that calls `check_action_access`."""

    from oss.src.core.access.context import (  # noqa: PLC0415
        reset_request_access,
        set_request_access,
    )

    access = make_request_access(
        envelope=make_envelope(kind="human", principal_id=user_id),
        credential_kind="bearer_session",
    )
    token = set_request_access(access)
    try:
        yield access
    finally:
        reset_request_access(token)
