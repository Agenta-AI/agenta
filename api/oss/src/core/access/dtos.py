from datetime import datetime
from enum import Enum
from typing import Optional, Tuple, Union
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from oss.src.core.access.permissions.types import Permission
from oss.src.core.account_choices.dtos import RunAccount


class RoleRequirement(BaseModel):
    role: str  # slug; the legacy `role=...` check


Action = Union[Permission, RoleRequirement]


class DecisionReason(str, Enum):
    ROLE = "role"
    PROJECT_OWNER = "project_owner"
    ORGANIZATION_OWNER = "organization_owner"
    NOT_MEMBER = "not_member"
    MISSING_CAPABILITY = "missing_capability"
    PARENT_RUN_EXPIRED = "parent_run_expired"
    PRINCIPAL_INACTIVE = "principal_inactive"
    RESTRICTED_BY_AUTHORITY = "restricted_by_authority"
    # The allow reason of `check_eligibility`, which checks no capability.
    ELIGIBLE = "eligible"
    # A resource rule (an agent's or a session's sharing policy) refused the action.
    # Internal: HTTP shows it only as `details.reason` of `access_denied`, or hides it
    # behind `not_found`.
    RESOURCE_DENIED = "resource_denied"


class Decision(BaseModel):
    allowed: bool
    reason: DecisionReason


class OfferedRoles(BaseModel):
    """The roles a plan lets an invite or a role change set (slugs, catalog order), and
    its floor role: the role of an invite that names none, and of a member whose role
    is removed. `member` without the RBAC entitlement, `viewer` with it."""

    roles: list[str]
    floor_role: str


# -- run principal (M2) -------------------------------------------------------------
#
# One shape for token claims and the stored `run_envelope` jsonb. Every model is frozen
# and refuses unknown keys, so an older pod fails closed on a claim or a stored envelope
# that a later change extended. Every `Optional` field has a `None` default: the cache
# serializer drops `None` fields, and a required field missing on read turns every cache
# read into a miss.

_FROZEN = ConfigDict(frozen=True, extra="forbid")


class PrincipalKind(str, Enum):
    HUMAN = "human"
    # Read-only: references stored before service accounts. New requests and new work
    # store the key's user (`human`) or its service account. To know that a request
    # used a key, read `RequestCredentialKind.API_KEY`, never this kind.
    API_KEY = "api_key"
    INSTALLATION = "installation"
    SERVICE_ACCOUNT = "service_account"


class PrincipalRef(BaseModel):
    model_config = _FROZEN

    kind: PrincipalKind
    id: UUID  # users.id | api_keys.id | channel_agents.id | service_accounts.id


class AgentRef(BaseModel):
    model_config = _FROZEN

    id: UUID  # workflow artifact id


class RunRestrictions(BaseModel):
    model_config = _FROZEN

    # Unsupported in M2: `AccessService.decide` denies any non-null value.
    agent: Optional[AgentRef] = None


class RunAuthority(BaseModel):
    model_config = _FROZEN

    principal: PrincipalRef
    organization_id: UUID
    project_id: UUID
    restrictions: RunRestrictions = RunRestrictions()
    # Installation only: the linked channel user whose role the run uses. None: the
    # binding creator's role.
    linked_user_id: Optional[UUID] = None

    @model_validator(mode="after")
    def _linked_user_only_for_installation(self) -> "RunAuthority":
        if (
            self.linked_user_id is not None
            and self.principal.kind != PrincipalKind.INSTALLATION
        ):
            raise ValueError("linked_user_id is set only for an installation principal")
        return self


class RunOrigin(str, Enum):
    WEB = "web"
    API = "api"
    INSTALLATION = "installation"
    SCHEDULE = "schedule"
    SUBSCRIPTION = "subscription"
    EVALUATION = "evaluation"
    CHILD = "child"
    CALLING_SESSION = "calling_session"


class RunDeadline(BaseModel):
    """What every later credential of a run keeps from its first one: the moment the run
    ends (Unix seconds), and the id of the key that signs it. One value, so that nobody can
    copy the deadline and lose the key. Without a key id, the run started before key ids
    existed: nothing can sign for it any more, and it counts as ended.

    Where a caller passes `None` instead of a RunDeadline, it asks for a first mint: a new
    deadline, signed with AGENTA_SECRET_TOKEN_KEY. It never means "no deadline"."""

    model_config = _FROZEN

    at: int = Field(strict=True, gt=0)
    signing_key_id: Optional[str]


class RunContext(BaseModel):
    model_config = _FROZEN

    run_id: Optional[str] = None  # runner turn id; None for web, direct-API, batch runs
    parent_run_id: Optional[str] = None
    # Keep the calling run's deadline through queued session input delivery.
    parent_run_deadline_at: Optional[int] = Field(
        default=None, strict=True, gt=0, exclude_if=lambda value: value is None
    )
    # The signing key id of the calling run's credential. Read it through `parent_run_deadline`.
    parent_run_signing_key_id: Optional[str] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    origin: RunOrigin
    # api: key id; installation: binding id; schedule/subscription: trigger id;
    # evaluation: evaluation run id; calling_session: the calling session id;
    # web, child (a blocking workflow call): None
    origin_id: Optional[str] = None

    @property
    def parent_run_deadline(self) -> Optional[RunDeadline]:
        if self.parent_run_deadline_at is None:
            return None
        return RunDeadline(
            at=self.parent_run_deadline_at,
            signing_key_id=self.parent_run_signing_key_id,
        )


class RunSender(BaseModel):
    model_config = _FROZEN

    user_id: Optional[UUID] = None
    external_key: Optional[str] = None

    @model_validator(mode="after")
    def _one_field(self) -> "RunSender":
        if self.user_id is None and self.external_key is None:
            raise ValueError("a sender needs a user id or an external key")
        return self


class RunApproval(BaseModel):
    model_config = _FROZEN

    principal: PrincipalRef  # the approving principal
    user_id: Optional[UUID] = None  # acting user of the approver
    external_key: Optional[str] = None  # channel answer only
    # True when the answer came with a run credential, or with no known person or channel
    # credential: such an answer may not approve anything. Set only by
    # `approval_from_request`. Serialized only when true, and a missing key
    # reads as false: an older pod refuses unknown keys, and no stored envelope carries
    # true, because every path refuses it before it stores anything.
    is_run_credential: bool = Field(default=False, exclude_if=lambda value: not value)


class RunEnvelope(BaseModel):
    model_config = _FROZEN

    authority: RunAuthority
    context: RunContext
    sender: Optional[RunSender] = None
    approved_by: Optional[RunApproval] = None


class RequestCredentialKind(str, Enum):
    BEARER_SESSION = "bearer_session"
    API_KEY = "api_key"
    RUN_CREDENTIAL = "run_credential"
    # The two keys of the private port. They carry no user, organization or project.
    ADMIN = "admin"
    MAINTENANCE = "maintenance"


class RefusalReason(str, Enum):
    """Why the auth middleware refused a request: a fixed code for the access log,
    never exception text."""

    INVALID_CREDENTIAL = "invalid_credential"
    SESSION_EXPIRED = "session_expired"
    SESSION_UNREADABLE = "session_unreadable"
    UNKNOWN_USER = "unknown_user"
    UNKNOWN_PROJECT = "unknown_project"
    NO_MEMBERSHIP = "no_membership"
    NO_ACCESS = "no_access"
    POLICY_DENIED = "policy_denied"
    FORBIDDEN = "forbidden"
    BAD_REQUEST = "bad_request"
    AUTH_UNAVAILABLE = "auth_unavailable"
    INTERNAL_ERROR = "internal_error"


class ResourceKind(str, Enum):
    AGENT = "agent"
    SESSION = "session"
    MOUNT = "mount"


class ResourceRef(BaseModel):
    model_config = _FROZEN

    kind: ResourceKind
    id: str  # agent: artifact id; session: session id; mount: mount id


class PrincipalRecord(BaseModel):
    """What `PrincipalsDAO.fetch_principal` returns. Cached."""

    model_config = _FROZEN

    principal: PrincipalRef
    project_id: Optional[UUID] = None  # None for a human
    # human: itself; api_key: created_by_id, or its service account; installation:
    # channel_agents.created_by_id; service_account: itself
    acting_user_id: Optional[UUID] = None
    is_active: bool
    expires_at: Optional[datetime] = None  # api_key: expiration_date
    # Service accounts (also an `api_key` reference to a service key, and an
    # installation whose binding a live service account created): the stored role and
    # the project's organization. With a role, the decision reads no membership.
    role: Optional[str] = None
    organization_id: Optional[UUID] = None

    @property
    def has_stored_role(self) -> bool:
        """A service account, a stored key reference to one, or an installation whose
        binding a live service account created: a member of its own project with the
        stored role, never through a membership read."""

        return (
            self.role is not None
            and self.organization_id is not None
            and self.project_id is not None
        )


class RequestAccess(BaseModel):
    """The principal of the current request, set by the auth middleware."""

    model_config = _FROZEN

    principal: PrincipalRef
    authority: RunAuthority
    credential_kind: RequestCredentialKind
    acting_user_id: UUID  # == request.state.user_id
    envelope: Optional[RunEnvelope] = None  # run_credential only
    # run_credential only: the ready accounts of the run's "user" items (the
    # `run_accounts` claim). Read through `account_choices.claims.run_account`.
    run_accounts: Tuple[RunAccount, ...] = ()
    # run_credential only: the agent the run executes (the `run_agent_id` claim).
    run_agent_id: Optional[UUID] = None
    # run_credential only: the session the run belongs to (the `run_session_id` claim).
    run_session_id: Optional[str] = None


class UserPrincipals(BaseModel):
    """What a user deletion must invalidate, read before the delete: the user's API
    keys, the channel bindings they created, and the projects where their membership
    can be cached (member projects and the projects of their keys)."""

    model_config = _FROZEN

    user_id: UUID
    api_key_ids: list[UUID] = []
    binding_ids: list[UUID] = []
    project_ids: list[UUID] = []


class ScopePrincipals(BaseModel):
    """What deleting organizations or projects must invalidate, read
    before the delete: the projects that go, and the API keys, channel bindings and
    service accounts in them (removed by the cascade)."""

    model_config = _FROZEN

    project_ids: list[UUID] = []
    api_key_ids: list[UUID] = []
    binding_ids: list[UUID] = []
    service_account_ids: list[UUID] = []
