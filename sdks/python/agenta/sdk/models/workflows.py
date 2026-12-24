# /agenta/sdk/models/running.py

from os import environ
from typing import Any, Dict, Optional, Union, List, Literal
from uuid import UUID
from urllib.parse import urlparse

from jsonschema.exceptions import SchemaError
from jsonschema import (
    Draft202012Validator,
    Draft201909Validator,
    Draft7Validator,
    Draft4Validator,
    Draft6Validator,
)
from pydantic import (
    BaseModel,
    ConfigDict,
    PrivateAttr,
    model_validator,
    ValidationError,
    Field,
)

from agenta.sdk.redaction.redactor import strip_echoed_key_fragments
from agenta.sdk.models.shared import (
    TraceID,
    SpanID,
    SessionID,
    Link,
    Identifier,
    Slug,
    Reference,
    Selector,
    Lifecycle,
    Header,
    Metadata,
    Data,
    Schema,
    Status,
    AliasConfig,
    sync_alias,
)

from agenta.sdk.models.git import (
    Artifact,
    ArtifactCreate,
    ArtifactEdit,
    ArtifactFork,
    Variant,
    VariantCreate,
    VariantEdit,
    VariantQuery,
    VariantFork,
    Revision,
    RevisionCreate,
    RevisionEdit,
    RevisionQuery,
    RevisionCommit,
    RevisionsLog,
    RevisionFork,
)


class JsonSchemas(BaseModel):
    parameters: Optional[Schema] = None
    inputs: Optional[Schema] = None
    outputs: Optional[Schema] = None


class WorkflowFlags(BaseModel):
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
    # user-defined
    is_application: bool = False
    is_evaluator: bool = False
    is_snippet: bool = False


class WorkflowQueryFlags(BaseModel):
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
    # user-defined
    is_application: Optional[bool] = None
    is_evaluator: Optional[bool] = None
    is_snippet: Optional[bool] = None


class WorkflowInvokeRequestFlags(BaseModel):
    """Per-call command directives. ``stream``/``trim``/``force`` are handler-owned,
    unset=False; ``resolve`` is middleware-owned (stripped before the handler), unset=True.
    """

    stream: Optional[bool] = None
    trim: Optional[bool] = None
    force: Optional[bool] = None
    resolve: Optional[bool] = None
    # A shared-event sender may close invoke after acceptance without owning the turn lifetime.
    detached: Optional[bool] = None


class WorkflowRevisionData(BaseModel):
    model_config = ConfigDict(extra="forbid")

    uri: Optional[str] = None

    url: Optional[str] = None
    headers: Optional[Dict[str, Union[str, Reference]]] = None

    runtime: Optional[Literal["python", "typescript", "javascript"]] = None
    script: Optional[str] = None

    schemas: Optional[JsonSchemas] = None

    parameters: Optional[Data] = None

    # The artifact is marked as an evaluator. A private attribute: set only from what the
    # API returned, never from a request body.
    _is_evaluator: bool = PrivateAttr(default=False)

    @model_validator(mode="after")
    def _validate(self) -> "WorkflowRevisionData":
        errors = []

        if self.schemas:
            for key, schema in self.schemas.model_dump().items():
                try:
                    if not schema:
                        continue
                    validator_class = self._get_validator_class_from_schema(schema)
                    validator_class.check_schema(schema)
                except SchemaError as e:
                    errors.append(
                        {
                            "loc": ("schemas", key),
                            "msg": f"Invalid JSON Schema: {e.message}",
                            "type": "value_error.jsonschema",
                            "ctx": {"error": str(e)},
                            "input": schema,
                        }
                    )

        if self.url and not self._is_valid_http_url(self.url):
            errors.append(
                {
                    "loc": ("url",),
                    "msg": "Invalid HTTP(S) URL",
                    "type": "value_error",
                    "ctx": {"error": "Invalid URL format"},
                    "input": self.url,
                }
            )

        if errors:
            raise ValidationError.from_exception_data(
                self.__class__.__name__,
                errors,  # type: ignore
            )

        return self

    @staticmethod
    def _get_validator_class_from_schema(schema: Dict[str, Any]):
        schema_uri = schema.get(
            "$schema", "https://json-schema.org/draft/2020-12/schema"
        )
        if "2020-12" in schema_uri:
            return Draft202012Validator
        elif "2019-09" in schema_uri:
            return Draft201909Validator
        elif "draft-07" in schema_uri:
            return Draft7Validator
        elif "draft-06" in schema_uri:
            return Draft6Validator
        elif "draft-04" in schema_uri:
            return Draft4Validator
        else:
            return Draft202012Validator

    @staticmethod
    def _is_valid_http_url(url: str) -> bool:
        parsed = urlparse(url)
        return parsed.scheme in ("http", "https") and bool(parsed.netloc)


class WorkflowServiceStatus(Status):
    type: Optional[str] = None
    stacktrace: Optional[Union[list[str], str]] = None
    # A stable slug naming the CLASS of failure, for a client that must branch on it (for
    # example to offer a "Sign in again" button). It is not the HTTP status: ``code`` above is
    # the integer status, and one status covers many failure classes. Set only when the raised
    # exception names one, so every other error body stays exactly as it was.
    failure_code: Optional[str] = None
    # Seconds the caller should wait before it sends the same request again, when the failure is
    # temporary and the server can say how long. It also rides the response's `Retry-After`
    # header. Set only when the raised exception names one.
    retry_after: Optional[int] = None
    # Structured facts about the failure that a client acts on, for a failure class that
    # has them (``agent_needs_setup`` carries its ``requirements`` here). Never a secret.
    details: Optional[Dict[str, Any]] = None


def failure_code_of(exception: BaseException) -> Optional[str]:
    """The stable failure slug an exception declares, or ``None``.

    Two places build an error response from a raised exception: the running normalizer (which
    catches a handler's own exception) and the invoke routing layer (which catches everything
    else). Both fill :attr:`WorkflowServiceStatus.failure_code` from here so the same failure
    cannot answer with a code on one path and without one on the other.

    Only a non-empty string counts. Anything else names no class, which is what ``None`` says.
    """
    code = getattr(exception, "failure_code", None)
    return code if isinstance(code, str) and code else None


def details_of(exception: BaseException) -> Optional[Dict[str, Any]]:
    """The structured failure facts an exception declares, or ``None``.

    Read by the same two sites as :func:`failure_code_of`, for the same reason. Only a
    non-empty dict counts.
    """
    details = getattr(exception, "failure_details", None)
    return details if isinstance(details, dict) and details else None


def retry_after_of(exception: BaseException) -> Optional[int]:
    """The seconds to wait before a retry that an exception declares, or ``None``.

    Read by the same two sites as :func:`failure_code_of`, for the same reason. Only a
    non-negative ``int`` counts.
    """
    seconds = getattr(exception, "retry_after", None)
    if isinstance(seconds, bool) or not isinstance(seconds, int) or seconds < 0:
        return None
    return seconds


# Whether an error body returns its Python traceback to whoever made the request.
#
# Off. These bodies answer `POST /services/agent/v0/invoke`, which the playground calls from
# a browser, so the traceback was shipped to a page: module paths, the service's own layout,
# the local variables a frame's line quotes, and roughly two kilobytes of it per refusal.
# None of that is the caller's to see, and the SDK already says so where it is explicit — a
# configuration mistake "carries a 4xx and no stacktrace"
# (`engines/running/errors.py::UnknownConnectionV0Error`).
#
# Nothing is lost operationally: the traceback is logged either way, which is where an
# operator was going to read it. The switch exists for a developer running the service
# locally against their own browser, and is read per call so setting it needs no restart and
# a test can pin it.
#
# It lives here, beside `failure_code_of`, for the same reason that does: the running
# normalizer and the invoke routing layer both build an error body from a raised exception,
# and a traceback withheld on one path and returned on the other is the defect rather than
# the fix (D68).
_INCLUDE_STACKTRACE_ENV_VAR = "AGENTA_SDK_ERRORS_INCLUDE_STACKTRACE"
_TRUTHY = frozenset({"1", "true", "yes", "on"})


def returns_stacktrace() -> bool:
    return (environ.get(_INCLUDE_STACKTRACE_ENV_VAR) or "").strip().lower() in _TRUTHY


def returned_stacktrace(stacktrace: Optional[Any]) -> Optional[Any]:
    """The traceback to put on an error body, which is normally none of it."""
    if not returns_stacktrace():
        return None

    # The traceback repeats the exception text, so it carries whatever the message did.
    if isinstance(stacktrace, str):
        return strip_echoed_key_fragments(stacktrace)
    if isinstance(stacktrace, list):
        return [
            strip_echoed_key_fragments(line) if isinstance(line, str) else line
            for line in stacktrace
        ]
    return stacktrace


class WorkflowRequestData(BaseModel):
    revision: Optional[dict] = None
    parameters: Optional[dict] = None
    #
    testcase: Optional[dict] = None
    inputs: Optional[dict] = None
    #
    trace: Optional[dict] = None
    outputs: Optional[Any] = None


# alias
WorkflowServiceRequestData = WorkflowRequestData


class WorkflowServiceResponseData(BaseModel):
    outputs: Optional[Any] = None


class WorkflowBaseRequest(Metadata, SessionID):
    version: Optional[str] = "2025.07.14"

    # ``flags`` stays the loose dict from ``Metadata`` (the request boundary is
    # intentionally dict-ish, forgiving). Per-call COMMAND directives carried in it
    # — ``stream`` / ``trim`` / ``force`` / ``resolve`` — are described and
    # parsed by ``WorkflowInvokeRequestFlags`` in the running layer; it is the typed
    # accessor, not the wire type.

    references: Optional[Dict[str, Union[Reference, Dict[str, Any]]]] = None
    links: Optional[Dict[str, Union[Link, Dict[str, Any]]]] = None

    selector: Optional[Selector] = None

    secrets: Optional[Dict[str, Any]] = None
    credentials: Optional[str] = None

    # ``session_id`` is contributed by the SessionID mixin.

    @model_validator(mode="before")
    def _coerce_nested_models(cls, values: Dict[str, Any]) -> Dict[str, Any]:
        if "references" in values and isinstance(values["references"], dict):
            values["references"] = {
                k: (Reference(**v) if isinstance(v, dict) else v)
                for k, v in values["references"].items()
            }

        if "links" in values and isinstance(values["links"], dict):
            values["links"] = {
                k: (Link(**v) if isinstance(v, dict) else v)
                for k, v in values["links"].items()
            }

        return values


# back-compat alias
WorkflowServiceBaseRequest = WorkflowBaseRequest


class WorkflowInvokeRequest(WorkflowBaseRequest):
    data: Optional[WorkflowRequestData] = None
    on_busy: Optional[Literal["reject", "queue", "steer"]] = None

    # The revision the API itself read for this request. A private attribute: no request
    # body can set it, and it never goes on the wire.
    _server_revision: Any = PrivateAttr(default=None)


# back-compat alias
WorkflowServiceRequest = WorkflowInvokeRequest


class WorkflowInspectRequest(Metadata, SessionID):
    version: Optional[str] = "2025.07.14"

    # ``session_id`` is contributed by the SessionID mixin — at the same level as
    # on the invoke request, so inspect can be scoped to a session too.

    revision: Optional[Dict[str, Any]] = None

    references: Optional[Dict[str, Union[Reference, Dict[str, Any]]]] = None

    selector: Optional[Selector] = None

    @model_validator(mode="before")
    def _coerce_nested_models(cls, values: Dict[str, Any]) -> Dict[str, Any]:
        if "references" in values and isinstance(values["references"], dict):
            values["references"] = {
                k: (Reference(**v) if isinstance(v, dict) else v)
                for k, v in values["references"].items()
            }

        return values


# back-compat alias
WorkflowServiceInspectRequest = WorkflowInspectRequest


class WorkflowInspectResponse(Metadata, SessionID):
    """The ``/inspect`` response: the resolved workflow revision, plus a ready-made request.

    ``/inspect`` is a public edge — it tells a client which form to render and which inputs,
    parameters, and outputs a workflow has. On main, ``/inspect`` returned a whole
    ``WorkflowInvokeRequest`` AS the response; this model makes the response explicit while
    keeping that request available, demoted to a field:

    - ``revision`` is a :class:`WorkflowRevision`, UNMODIFIED. Its ``data`` is the
      :class:`WorkflowRevisionData`, so the schemas live where they always do, at
      ``response.revision.data.schemas`` — never lifted out, never reshaped.
    - ``request`` is the ready-made :class:`WorkflowInvokeRequest` (what main used to return as
      the whole response). A client that wants a prepared request reads ``response.request``;
      a client that wants the revision reads ``response.revision``. Neither is derived from or
      mutates the other.

    ``revision.data.schemas.outputs`` is a plain JSON Schema — never keyed by output surface.
    ``session_id`` (from the SessionID mixin) is set when the inspect is session-scoped.
    """

    version: Optional[str] = "2025.07.14"

    # Loose dicts at the wire boundary, like ``WorkflowRequestData.revision`` /
    # ``WorkflowInspectRequest.revision`` (move to typed later, consistently across all of them):
    #   ``revision`` carries a ``WorkflowRevision`` shape  -> schemas at ``revision.data.schemas``
    #   ``request``  carries a ``WorkflowInvokeRequest`` shape (the ready-made request)
    revision: Optional[dict] = None
    request: Optional[dict] = None


# back-compat alias
WorkflowServiceInspectResponse = WorkflowInspectResponse


class WorkflowBaseResponse(TraceID, SpanID, SessionID):
    version: Optional[str] = "2025.07.14"

    status: Optional[WorkflowServiceStatus] = WorkflowServiceStatus()

    # ``session_id`` (from the SessionID mixin) is the resolved session id, minted or
    # echoed by the running normalizer, alongside ``trace_id`` / ``span_id``. ``None``
    # when no session is in play.


# back-compat alias
WorkflowServiceBaseResponse = WorkflowBaseResponse


class WorkflowBatchResponse(WorkflowBaseResponse):
    data: Optional[WorkflowServiceResponseData] = None


# back-compat alias
WorkflowServiceBatchResponse = WorkflowBatchResponse


class WorkflowStreamingResponse(WorkflowBaseResponse):
    generator: Any  # Callable[[], AsyncGenerator[Any, None]]

    model_config = ConfigDict(arbitrary_types_allowed=True)

    async def iterator(self):
        async for item in self.generator():
            yield item


# back-compat alias
WorkflowServiceStreamResponse = WorkflowStreamingResponse


WorkflowServiceResponse = Union[
    WorkflowServiceBatchResponse,
    WorkflowServiceStreamResponse,
]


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


# workflows --------------------------------------------------------------------


class Workflow(Artifact):
    flags: Optional[WorkflowFlags] = None


class WorkflowCreate(ArtifactCreate):
    flags: Optional[WorkflowFlags] = None


class WorkflowEdit(ArtifactEdit):
    flags: Optional[WorkflowFlags] = None


# workflow variants ------------------------------------------------------------


class WorkflowVariant(
    Variant,
    WorkflowIdAlias,
):
    flags: Optional[WorkflowFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("workflow_id", "artifact_id", self)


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
    flags: Optional[WorkflowFlags] = None


# workflow revisions -----------------------------------------------------------


class WorkflowRevision(
    Revision,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
    WorkflowSlugAlias,
    WorkflowVariantSlugAlias,
):
    flags: Optional[WorkflowFlags] = None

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
    flags: Optional[WorkflowFlags] = None


class WorkflowRevisionCommit(
    RevisionCommit,
    WorkflowIdAlias,
    WorkflowVariantIdAlias,
):
    flags: Optional[WorkflowFlags] = None

    data: Optional[WorkflowRevisionData] = None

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
    flags: Optional[WorkflowFlags] = None

    data: Optional[WorkflowRevisionData] = None


class WorkflowRevisionForkAlias(AliasConfig):
    workflow_revision: Optional[WorkflowRevisionFork] = None

    revision: Optional[RevisionFork] = Field(
        default=None,
        exclude=True,
        alias="workflow_revision",
    )


class WorkflowVariantFork(VariantFork):
    flags: Optional[WorkflowFlags] = None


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


# ------------------------------------------------------------------------------


class EvaluatorRevision(BaseModel):
    id: Optional[UUID] = None
    slug: Optional[str] = None
    version: Optional[str] = None

    data: Optional[WorkflowRevisionData] = None

    evaluator_id: Optional[UUID] = None
    evaluator_variant_id: Optional[UUID] = None
    evaluator_slug: Optional[str] = None
    evaluator_variant_slug: Optional[str] = None


class ApplicationServiceRequest(WorkflowServiceRequest):
    pass


class ApplicationServiceBatchResponse(WorkflowServiceBatchResponse):
    pass


class EvaluatorServiceRequest(WorkflowServiceRequest):
    pass


class EvaluatorServiceBatchResponse(WorkflowServiceBatchResponse):
    pass


# oss.src.core.evaluators.dtos


class EvaluatorIdAlias(AliasConfig):
    evaluator_id: Optional[UUID] = None
    workflow_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="evaluator_id",
    )


class EvaluatorVariantIdAlias(AliasConfig):
    evaluator_variant_id: Optional[UUID] = None
    workflow_variant_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="evaluator_variant_id",
    )


class EvaluatorSlugAlias(AliasConfig):
    evaluator_slug: Optional[str] = None
    workflow_slug: Optional[str] = Field(
        default=None,
        exclude=True,
        alias="evaluator_slug",
    )


class EvaluatorVariantSlugAlias(AliasConfig):
    evaluator_variant_slug: Optional[str] = None
    workflow_variant_slug: Optional[str] = Field(
        default=None,
        exclude=True,
        alias="evaluator_variant_slug",
    )


class EvaluatorRevisionData(WorkflowRevisionData):
    model_config = ConfigDict(extra="forbid")


class EvaluatorFlags(WorkflowFlags):
    def __init__(self, **data):
        data["is_application"] = False
        data["is_evaluator"] = True
        data["is_snippet"] = False

        super().__init__(**data)


class SimpleEvaluatorFlags(EvaluatorFlags):
    pass


class SimpleEvaluatorData(EvaluatorRevisionData):
    pass


class Evaluator(Workflow):
    flags: Optional[EvaluatorFlags] = None


class SimpleEvaluatorRevision(
    WorkflowRevision,
    EvaluatorIdAlias,
    EvaluatorVariantIdAlias,
):
    flags: Optional[EvaluatorFlags] = None

    data: Optional[EvaluatorRevisionData] = None


class SimpleEvaluator(Identifier, Slug, Lifecycle, Header, Metadata):
    flags: Optional[SimpleEvaluatorFlags] = None

    data: Optional[SimpleEvaluatorData] = None


class SimpleEvaluatorCreate(Slug, Header, Metadata):
    flags: Optional[SimpleEvaluatorFlags] = None

    data: Optional[SimpleEvaluatorData] = None


class SimpleEvaluatorEdit(Identifier, Header, Metadata):
    flags: Optional[SimpleEvaluatorFlags] = None

    data: Optional[SimpleEvaluatorData] = None


class SimpleEvaluatorResponse(BaseModel):
    count: int = 0
    evaluator: Optional[SimpleEvaluator] = None


class EvaluatorRevisionResponse(BaseModel):
    count: int = 0
    evaluator_revision: Optional[EvaluatorRevision] = None


# oss.src.core.applications.dtos

# aliases ----------------------------------------------------------------------


class ApplicationIdAlias(AliasConfig):
    application_id: Optional[UUID] = None
    workflow_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="application_id",
    )


class ApplicationVariantIdAlias(AliasConfig):
    application_variant_id: Optional[UUID] = None
    workflow_variant_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="application_variant_id",
    )


class ApplicationRevisionIdAlias(AliasConfig):
    application_revision_id: Optional[UUID] = None
    workflow_revision_id: Optional[UUID] = Field(
        default=None,
        exclude=True,
        alias="application_revision_id",
    )


class ApplicationSlugAlias(AliasConfig):
    application_slug: Optional[str] = None
    workflow_slug: Optional[str] = Field(
        default=None,
        exclude=True,
        alias="application_slug",
    )


class ApplicationVariantSlugAlias(AliasConfig):
    application_variant_slug: Optional[str] = None
    workflow_variant_slug: Optional[str] = Field(
        default=None,
        exclude=True,
        alias="application_variant_slug",
    )


# globals ----------------------------------------------------------------------


class ApplicationFlags(WorkflowFlags):
    def __init__(self, **data):
        data["is_application"] = True

        super().__init__(**data)


# applications -------------------------------------------------------------------


class Application(Workflow):
    flags: Optional[ApplicationFlags] = None


class ApplicationCreate(WorkflowCreate):
    flags: Optional[ApplicationFlags] = None


class ApplicationEdit(WorkflowEdit):
    flags: Optional[ApplicationFlags] = None


# application variants -----------------------------------------------------------


class ApplicationVariant(
    WorkflowVariant,
    ApplicationIdAlias,
):
    flags: Optional[ApplicationFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("application_id", "workflow_id", self)


class ApplicationVariantCreate(
    WorkflowVariantCreate,
    ApplicationIdAlias,
):
    flags: Optional[ApplicationFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("application_id", "workflow_id", self)


class ApplicationVariantEdit(WorkflowVariantEdit):
    flags: Optional[ApplicationFlags] = None


# application revisions -----------------------------------------------------


class ApplicationRevisionData(WorkflowRevisionData):
    model_config = ConfigDict(extra="forbid")


class ApplicationRevision(
    WorkflowRevision,
    ApplicationIdAlias,
    ApplicationVariantIdAlias,
    ApplicationSlugAlias,
    ApplicationVariantSlugAlias,
):
    flags: Optional[ApplicationFlags] = None

    data: Optional[ApplicationRevisionData] = None

    def model_post_init(self, __context) -> None:
        sync_alias("application_id", "workflow_id", self)
        sync_alias("application_variant_id", "workflow_variant_id", self)
        sync_alias("application_slug", "workflow_slug", self)
        sync_alias("application_variant_slug", "workflow_variant_slug", self)


class ApplicationRevisionCreate(
    WorkflowRevisionCreate,
    ApplicationIdAlias,
    ApplicationVariantIdAlias,
):
    flags: Optional[ApplicationFlags] = None

    def model_post_init(self, __context) -> None:
        sync_alias("application_id", "workflow_id", self)
        sync_alias("application_variant_id", "workflow_variant_id", self)


class ApplicationRevisionEdit(WorkflowRevisionEdit):
    flags: Optional[ApplicationFlags] = None


class ApplicationRevisionCommit(
    WorkflowRevisionCommit,
    ApplicationIdAlias,
    ApplicationVariantIdAlias,
):
    flags: Optional[ApplicationFlags] = None

    data: Optional[ApplicationRevisionData] = None

    def model_post_init(self, __context) -> None:
        sync_alias("application_id", "workflow_id", self)
        sync_alias("application_variant_id", "workflow_variant_id", self)


class ApplicationRevisionResponse(BaseModel):
    count: int = 0
    application_revision: Optional[ApplicationRevision] = None


class ApplicationRevisionsResponse(BaseModel):
    count: int = 0
    application_revisions: List[ApplicationRevision] = []


# simple applications ------------------------------------------------------------


class SimpleApplicationFlags(ApplicationFlags):
    pass


class SimpleApplicationData(ApplicationRevisionData):
    pass


class SimpleApplication(Identifier, Slug, Lifecycle, Header, Metadata):
    flags: Optional[SimpleApplicationFlags] = None

    data: Optional[SimpleApplicationData] = None


class SimpleApplicationCreate(Slug, Header, Metadata):
    flags: Optional[SimpleApplicationFlags] = None

    data: Optional[SimpleApplicationData] = None


class SimpleApplicationEdit(Identifier, Header, Metadata):
    flags: Optional[SimpleApplicationFlags] = None

    data: Optional[SimpleApplicationData] = None


class SimpleApplicationResponse(BaseModel):
    count: int = 0
    application: Optional[SimpleApplication] = None


class SimpleApplicationsResponse(BaseModel):
    count: int = 0
    applications: List[SimpleApplication] = []


# end of oss.src.core.applications.dtos
