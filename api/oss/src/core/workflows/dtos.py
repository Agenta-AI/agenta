from typing import Optional, Dict, Any, Literal, Union, List  # noqa: F401
from uuid import UUID, uuid4  # noqa: F401

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    model_validator,
)

from oss.src.core.git.dtos import (
    Artifact,
    ArtifactCreate,
    ArtifactEdit,
    ArtifactQuery,
    ArtifactFork,
    #
    Variant,
    VariantCreate,
    VariantEdit,
    VariantQuery,
    VariantFork,
    #
    Revision,
    RevisionCreate,
    RevisionEdit,
    RevisionQuery,
    RevisionFork,
    RevisionCommit,
    RevisionsLog,
)

from oss.src.core.shared.dtos import sync_alias, AliasConfig
from oss.src.core.sharing.dtos import AccessPolicy, Visibility
from oss.src.core.shared.dtos import (  # noqa: F401
    Identifier,
    Slug,
    Version,
    Lifecycle,
    Header,
    Data,
    Metadata,
    Reference,
    Link,
    Schema,
    Trace,
    # Credentials,
    # Secret,
)

from agenta.sdk.models.workflows import (
    WorkflowServiceRequestData,  # noqa: F401
    WorkflowServiceResponseData,  # noqa: F401
    WorkflowServiceRequest,  # noqa: F401
    WorkflowServiceResponse,  # noqa: F401
    WorkflowServiceBatchResponse,  # noqa: F401
    WorkflowServiceStreamResponse,  # noqa: F401
    #
    JsonSchemas,  # noqa: F401
    WorkflowRevisionData as BaseWorkflowRevisionData,
)


class WorkflowRevisionData(BaseWorkflowRevisionData):
    pass


WorkflowRevisionCommitData = WorkflowRevisionData


# aliases ----------------------------------------------------------------------


class WorkflowIdAlias(AliasConfig):
    workflow_id: Optional[UUID] = None
    artifact_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="workflow_id",
    )


class WorkflowVariantIdAlias(AliasConfig):
    workflow_variant_id: Optional[UUID] = None
    variant_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="workflow_variant_id",
    )


class WorkflowRevisionIdAlias(AliasConfig):
    workflow_revision_id: Optional[UUID] = None
    revision_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="workflow_revision_id",
    )


class WorkflowSlugAlias(AliasConfig):
    workflow_slug: Optional[str] = None
    artifact_slug: Optional[str] = Field(
        default=None,
        exclude=True,
        alias="workflow_slug",
    )


class WorkflowVariantSlugAlias(AliasConfig):
    workflow_variant_slug: Optional[str] = None
    variant_slug: Optional[str] = Field(
        default=None,
        exclude=True,
        alias="workflow_variant_slug",
    )


# globals ----------------------------------------------------------------------


class WorkflowArtifactFlags(BaseModel):
    # role / intent (user-declared, persisted)
    is_application: bool = False
    is_evaluator: bool = False
    is_snippet: bool = False


class WorkflowVariantFlags(WorkflowArtifactFlags):
    pass


class WorkflowRevisionFlags(WorkflowArtifactFlags):
    # uri-derived
    ## source
    is_managed: bool = False
    ## kind
    is_custom: bool = False
    ## key
    is_llm: bool = False
    is_hook: bool = False
    is_code: bool = False
    is_match: bool = False
    is_feedback: bool = False
    is_agent: bool = False
    is_skill: bool = False
    # interface-derived
    ## schema
    is_chat: bool = False
    ## hook
    has_url: bool = False
    ## code
    has_script: bool = False
    ## function
    has_handler: bool = False
    # slug-derived
    is_static: bool = False


class WorkflowArtifactQueryFlags(BaseModel):
    is_application: Optional[bool] = None
    is_evaluator: Optional[bool] = None
    is_snippet: Optional[bool] = None


class WorkflowVariantQueryFlags(WorkflowArtifactQueryFlags):
    pass


class WorkflowRevisionQueryFlags(WorkflowArtifactQueryFlags):
    # uri-derived
    ## source
    is_managed: Optional[bool] = None
    ## kind
    is_custom: Optional[bool] = None
    ## key
    is_llm: Optional[bool] = None
    is_hook: Optional[bool] = None
    is_code: Optional[bool] = None
    is_match: Optional[bool] = None
    is_feedback: Optional[bool] = None
    is_agent: Optional[bool] = None
    is_skill: Optional[bool] = None
    # interface-derived
    ## schema
    is_chat: Optional[bool] = None
    ## hook
    has_url: Optional[bool] = None
    ## code
    has_script: Optional[bool] = None
    ## function
    has_handler: Optional[bool] = None
    # slug-derived
    is_static: Optional[bool] = None


class WorkflowFlags(WorkflowRevisionFlags):
    """Legacy full workflow flag set."""


class WorkflowQueryFlags(WorkflowRevisionQueryFlags):
    """Legacy full workflow query flag set."""


class WorkflowCatalogFlags(WorkflowArtifactFlags):
    is_archived: bool = False
    is_recommended: bool = False
    # + is_application, is_evaluator, is_snippet


# workflows --------------------------------------------------------------------


class WorkflowArtifact(Artifact):
    """An artifact row of a workflow list query, with the agent's access policy read
    in the same statement."""

    access: Optional[AccessPolicy] = None


class Workflow(Artifact):
    flags: Optional[WorkflowArtifactFlags] = None

    # The applied policy on create, and the policy on list queries (`query_workflows`).
    # Direct reads (`fetch_workflow`, served from the artifact cache) leave it unset.
    access: Optional[AccessPolicy] = None


class WorkflowCreate(ArtifactCreate):
    flags: Optional[WorkflowFlags] = None

    # Requested visibility of a new agent. Omitted: private when the request has an
    # owner, else project. A private request without an owner is dropped.
    visibility: Optional[Visibility] = None


class WorkflowEdit(ArtifactEdit):
    flags: Optional[WorkflowFlags] = None


class WorkflowQuery(ArtifactQuery):
    flags: Optional[WorkflowArtifactQueryFlags] = None


# workflow variants ------------------------------------------------------------


class WorkflowVariant(
    Variant,
    WorkflowIdAlias,
    WorkflowSlugAlias,
):
    flags: Optional[WorkflowVariantFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)
        sync_alias("workflow_slug", "artifact_slug", self)


class WorkflowVariantCreate(
    VariantCreate,
    WorkflowIdAlias,
):
    flags: Optional[WorkflowFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)


class WorkflowVariantEdit(VariantEdit):
    flags: Optional[WorkflowFlags] = None


class WorkflowVariantQuery(VariantQuery):
    flags: Optional[WorkflowVariantQueryFlags] = None


# workflow revisions -----------------------------------------------------------


class WorkflowRevision(
    Revision,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
    WorkflowSlugAlias,
    WorkflowVariantSlugAlias,
):
    flags: Optional[WorkflowRevisionFlags] = None

    data: Optional[WorkflowRevisionData] = None

    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)
        sync_alias("workflow_variant_id", "variant_id", self)
        sync_alias("workflow_slug", "artifact_slug", self)
        sync_alias("workflow_variant_slug", "variant_slug", self)


class WorkflowRevisionCreate(
    RevisionCreate,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
):
    flags: Optional[WorkflowFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)
        sync_alias("workflow_variant_id", "variant_id", self)


class WorkflowRevisionEdit(RevisionEdit):
    flags: Optional[WorkflowFlags] = None


class WorkflowRevisionQuery(RevisionQuery):
    flags: Optional[WorkflowRevisionQueryFlags] = None


class WorkflowRevisionOperation(BaseModel):
    """One ordered operation. The new delta arm (agent-config-editing, contract 3.2).

    ``extra="forbid"`` applies to this NEW model only. The legacy ``set``/``remove`` arm
    stays permissive on purpose: tightening it would reject payloads that shipped
    playbooks send today and that the server has always ignored.
    """

    model_config = ConfigDict(extra="forbid")

    operation: Literal[
        "set",
        "merge",
        "remove",
        "edit_text",
        "add_item",
        "replace_item",
        "remove_item",
    ]
    # A segment is an object field name, or a {list, key} selector standing in place of a
    # list's name. The engine validates the shape and reports a precise reason code, so the
    # DTO keeps the loose type rather than duplicating that logic in two places.
    target: List[Any]
    value: Optional[Any] = None
    edits: Optional[List[Dict[str, str]]] = None
    match_mode: Optional[Literal["auto", "exact"]] = None


class WorkflowRevisionDelta(BaseModel):
    """Delta operations on a workflow revision's data tree.

    Two forms, never mixed (contract 3):

    - **legacy** — ``set``: a partial data tree deep-merged onto the base revision's data
      (nested dicts merge; scalars and lists replace); ``remove``: dotted key paths to
      delete (e.g. ``parameters.agent.tools``).
    - **ordered** — ``operations``: the seven verbs, applied in array order, all or
      nothing.

    The engine enforces the exclusivity and every operation rule; this model only carries
    the shapes.

    Unknown keys beside ``set``/``remove``/``operations`` are refused on the ORDERED arm
    only, so a caller cannot believe it sent an operation modifier the server never saw.
    A pure-legacy envelope keeps its shipped tolerance: the server has always ignored
    stray keys there, and playbooks in the field send them. Neither rule reaches the tree
    inside ``set``, which stays free-form.
    """

    model_config = ConfigDict(extra="ignore")

    set: Optional[Dict[str, Any]] = None
    remove: Optional[List[str]] = None
    operations: Optional[List[WorkflowRevisionOperation]] = None

    @model_validator(mode="before")
    @classmethod
    def _refuse_unknown_keys_on_the_ordered_arm(cls, data: Any) -> Any:
        if not isinstance(data, dict) or data.get("operations") is None:
            return data

        unknown = sorted(set(data) - set(cls.model_fields))

        if unknown:
            raise ValueError(
                f"unknown field(s) in the delta: {', '.join(unknown)}. "
                "An ordered delta carries only 'operations'."
            )

        return data


class WorkflowRevisionCommit(
    RevisionCommit,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
):
    flags: Optional[WorkflowFlags] = None

    data: Optional[WorkflowRevisionData] = None
    delta: Optional[WorkflowRevisionDelta] = None
    # A precondition on the commit, not a mutation, so it sits beside `delta` and never
    # inside it. The service enforces it (contract commit-transaction.md section 8).
    base_revision_id: Optional[UUID] = Field(
        default=None,
        description=(
            "The revision this change was built on. Omit it to keep today's "
            "last-write-wins behavior. Send it on a legacy delta and the commit is "
            "refused with `409` when the variant's head has moved since: sending the "
            "field is how a caller asks for that check. An ordered delta requires it."
        ),
    )

    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)
        sync_alias("workflow_variant_id", "variant_id", self)


class WorkflowRevisionsLog(
    RevisionsLog,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
    WorkflowRevisionIdAlias,
):
    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)
        sync_alias("workflow_variant_id", "variant_id", self)
        sync_alias("workflow_revision_id", "revision_id", self)


# forks ------------------------------------------------------------------------


class WorkflowRevisionFork(RevisionFork):
    flags: Optional[WorkflowRevisionFlags] = None

    data: Optional[WorkflowRevisionData] = None


class WorkflowRevisionForkAlias(AliasConfig):
    workflow_revision: Optional[WorkflowRevisionFork] = None

    revision: Optional[RevisionFork] = Field(
        default=None,
        exclude=True,
        alias="workflow_revision",
    )


class WorkflowVariantFork(VariantFork):
    flags: Optional[WorkflowVariantFlags] = None


class WorkflowVariantForkAlias(AliasConfig):
    workflow_variant: Optional[WorkflowVariantFork] = None

    variant: Optional[VariantFork] = Field(
        default=None,
        exclude=True,
        alias="workflow_variant",
    )


class WorkflowFork(
    ArtifactFork,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
    WorkflowVariantForkAlias,
    WorkflowRevisionIdAlias,
    WorkflowRevisionForkAlias,
):
    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)
        sync_alias("workflow_variant_id", "variant_id", self)
        sync_alias("workflow_variant", "variant", self)
        sync_alias("workflow_revision_id", "revision_id", self)
        sync_alias("workflow_revision", "revision", self)


# simple workflows -------------------------------------------------------------


class SimpleWorkflowFlags(WorkflowRevisionFlags):
    pass


class SimpleWorkflowQueryFlags(WorkflowRevisionQueryFlags):
    pass


class SimpleWorkflowData(WorkflowRevisionData):
    pass


class SimpleWorkflow(Identifier, Slug, Lifecycle, Header, Metadata):
    flags: Optional[SimpleWorkflowFlags] = None

    data: Optional[SimpleWorkflowData] = None

    variant_id: Optional[UUID] = None
    revision_id: Optional[UUID] = None

    # The applied policy on create, and the policy on list queries (`query`). Direct
    # reads leave it unset.
    access: Optional[AccessPolicy] = None


class SimpleWorkflowCreateResult(BaseModel):
    workflow: SimpleWorkflow
    # The content revision the create wrote, or found on a replay.
    revision: Optional[WorkflowRevision] = None
    replayed: bool


class SimpleWorkflowCreate(Slug, Header, Metadata):
    flags: Optional[SimpleWorkflowFlags] = None

    data: Optional[SimpleWorkflowData] = None

    # See `WorkflowCreate.visibility`.
    visibility: Optional[Visibility] = None


class SimpleWorkflowEdit(Identifier, Header, Metadata):
    flags: Optional[SimpleWorkflowFlags] = None

    data: Optional[SimpleWorkflowData] = None


class SimpleWorkflowQuery(Metadata):
    slug: Optional[str] = None
    slugs: Optional[List[str]] = None

    flags: Optional[SimpleWorkflowQueryFlags] = None


# WORKFLOW CATALOG -------------------------------------------------------------


class WorkflowCatalogMappingMixin:
    def _as_catalog_mapping(self) -> dict:
        return self.model_dump(mode="json", exclude_none=True)

    def __getitem__(self, item: str):
        return self._as_catalog_mapping()[item]

    def get(self, item: str, default=None):
        return self._as_catalog_mapping().get(item, default)

    def keys(self):
        return self._as_catalog_mapping().keys()

    def values(self):
        return self._as_catalog_mapping().values()

    def items(self):
        return self._as_catalog_mapping().items()

    def __contains__(self, item: str) -> bool:
        return item in self._as_catalog_mapping()


class WorkflowCatalogType(WorkflowCatalogMappingMixin, Header):
    key: str

    json_schema: Schema


class WorkflowCatalogHarness(WorkflowCatalogMappingMixin, Header):
    # One harness record in the `harnesses` catalog, resolved by `x-ag-harness-ref`. `capabilities`
    # is a field (not the whole record) so a record can grow other harness facts later.
    key: str

    capabilities: Optional[dict] = None


class WorkflowCatalogTemplate(WorkflowCatalogMappingMixin, Header):
    key: str

    slug: Optional[str] = None

    categories: Optional[list[str]] = None

    flags: Optional[WorkflowCatalogFlags] = None
    data: Optional[WorkflowRevisionData] = None


class WorkflowCatalogPreset(WorkflowCatalogMappingMixin, Header):
    key: str

    categories: Optional[list[str]] = None

    flags: Optional[WorkflowCatalogFlags] = None
    data: Optional[WorkflowRevisionData] = None


class WorkflowServiceDetachedResponse(BaseModel):
    """Result of a detached (fire-and-forget) workflow invoke.

    The run is owned by the runner once accepted; the caller never awaits completion.
    """

    run_id: str
    accepted: bool = True
    trace_id: Optional[str] = None
    span_id: Optional[str] = None


class CommitWarning(BaseModel):
    """One thing the caller should know about a commit that still succeeded.

    The codes are the engine's (change-set.md 7.1) plus `no_change`, which the commit
    wrapper owns. `target` carries contract-shaped segments, so a caller can act on the
    warning without parsing its prose.
    """

    code: str
    message: str
    target: Optional[List[Any]] = None
    operation_index: Optional[int] = None


class ReadConfigRevision(BaseModel):
    id: str
    version: Optional[str] = None
    workflow_variant_id: Optional[str] = None
    created_at: Optional[str] = None


class ReadConfigResponse(BaseModel):
    revision: ReadConfigRevision
    base_revision_id: str = Field(
        description="Copy this into your next commit's `base_revision_id`.",
    )
    is_draft: bool = False
    path: List[Any] = Field(default_factory=list)
    value: Any = None
    bytes: int = 0
    warnings: Optional[List[CommitWarning]] = None


class CreatedAgent(BaseModel):
    """What `SimpleWorkflowsService.create_agent` made: the agent, its first configured
    revision, the message of that revision, the engine's warnings, and the agent's stored
    visibility."""

    workflow: SimpleWorkflow
    revision: Optional[WorkflowRevision] = None
    # The agent's head now: the revision above, unless a replay finds later edits.
    head: Optional[WorkflowRevision] = None
    message: str
    warnings: List[CommitWarning] = Field(default_factory=list)
    visibility: Visibility


class DeltaResolution(BaseModel):
    """The resolved commit, the head it was built on, and the response's warnings.

    The head travels with the resolution because the no-change comparison runs on the
    ENRICHED result (contract commit-transaction.md 5.1), which the caller only holds
    after this returns.
    """

    commit: WorkflowRevisionCommit
    # The commit's data as a person may see it: header values masked, typed ones marked.
    shown_data: WorkflowRevisionData
    head: Optional[WorkflowRevision] = None
    warnings: List[CommitWarning] = Field(default_factory=list)


class ConfigReadOutcome(BaseModel):
    """One `read_config` answer: the value plus which revision produced it."""

    revision: WorkflowRevision
    path: List[Any] = Field(default_factory=list)
    value: Any = None
    bytes: int = 0
    is_draft: bool = False
    warnings: List[CommitWarning] = Field(default_factory=list)


class CommitOutcome(BaseModel):
    """What the commit endpoint answers with.

    ``revision`` is complete on BOTH statuses. On `no_change` it is the current head, so
    every existing consumer keeps working and a refresh with it is still correct.
    """

    revision: Optional[WorkflowRevision] = None
    status: Literal["committed", "no_change"] = "committed"
    warnings: List[CommitWarning] = Field(default_factory=list)


class ResolvedTarget(BaseModel):
    """The revision a request resolved to, and its artifact (M2 triggers check the
    principal against this target before they claim a delivery)."""

    artifact_id: UUID
    revision_id: UUID
    archived: bool = False
    # The user who committed the revision. A static revision with no stored change
    # is platform code: no author, and `is_static`.
    author: Optional[UUID] = None
    is_static: bool = False


# The reference keys that name an agent: the `workflow` and `application` families, each
# with `_variant` and `_revision`, and `environment` (resolved to its current revision).
# A superset of `core/channels/dtos.py::RESOLVABLE_AGENT_REFERENCE_KEYS`.
AGENT_REFERENCE_KEYS = frozenset(
    {
        "workflow",
        "workflow_variant",
        "workflow_revision",
        "application",
        "application_variant",
        "application_revision",
        "environment",
    }
)
