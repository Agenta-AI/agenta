# /agenta/sdk/middlewares/running/resolver.py
from functools import partial
from typing import Callable, Any, Optional, Dict

import httpx
import agenta as ag

from agenta.sdk.models.workflows import (
    WorkflowRequestData,
    WorkflowInvokeRequest,
    WorkflowRevisionData,
)
from agenta.sdk.contexts.routing import RoutingContext
from agenta.sdk.contexts.running import RunningContext
from agenta.sdk.contexts.tracing import TracingContext
from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.engines.running.utils import (
    retrieve_handler,
    parse_uri,
    seed_empty_parameters_from_configuration,
    is_agent_uri,
    is_code_execution_uri,
    is_user_custom_uri,
    has_pinned_revision_reference,
)
from agenta.sdk.engines.running.digest import (
    may_hold_embed,
    run_configuration_digest,
)
from agenta.sdk.engines.running.handlers import (
    auto_custom_code_run_v0,
    code_v0,
    remote_forward_v0,
)
from agenta.sdk.litellm.refusals import caller_fields
from agenta.sdk.utils.http_clients import async_api_http_client
from agenta.sdk.utils.logging import get_module_logger
from agenta.sdk.utils.header_masking import (
    MaskedHeaderValueError,
    has_masked_revision_data,
    restore_revision_data,
)
from agenta.sdk.engines.running.errors import (
    ArchivedReferenceV0Error,
    AgentConfigurationPermissionV0Error,
    CodeExecutionPermissionV0Error,
    InvalidConfigurationParameterV0Error,
    InvalidInterfaceURIV0Error,
    MissingConfigurationParameterV0Error,
    NotAnAgentV0Error,
    PermissionCheckUnavailableV0Error,
    UnresolvedReferenceV0Error,
)


log = get_module_logger(__name__)

# Hard bound when unwrapping decorated/wrapped handlers so dynamic mocks or
# cyclic wrapper graphs can never loop indefinitely.
_MAX_HANDLER_UNWRAP_DEPTH = 16

# Internal embeds resolution defaults (not user-configurable)
_EMBEDS_MAX_CHECKS = 20
_EMBEDS_MAX_DEPTH = 10
_EMBEDS_MAX_COUNT = 100
_EMBEDS_ERROR_POLICY = "exception"

# The embed marker key used in configuration dicts
_AG_EMBED_MARKER = "@ag.embed"


def _is_custom_hook_uri(uri: Optional[str]) -> bool:
    """True for any custom:hook URI regardless of whether a url is set."""
    if not uri:
        return False
    try:
        _provider, kind, key, _version = parse_uri(uri)
    except Exception:
        return False
    return kind == "custom" and key == "hook"


def _is_url_backed_custom_hook(revision: Optional[WorkflowRevisionData]) -> bool:
    """True for a custom-hook revision that carries a url (forwards remotely)."""
    return bool(revision and revision.url and _is_custom_hook_uri(revision.uri))


def _raise_bad_request(message: str) -> None:
    error = ValueError(message)
    error.status_code = 400  # type: ignore[attr-defined]
    raise error


def _raise_api_refusal(error: httpx.HTTPStatusError) -> None:
    try:
        detail = error.response.json().get("detail")
    except Exception:
        detail = None
    refusal = ValueError(detail if isinstance(detail, str) and detail else str(error))
    refusal.status_code = error.response.status_code  # type: ignore[attr-defined]
    raise refusal from error


def _has_reference_identity(ref: Any) -> bool:
    if ref is None:
        return False

    if hasattr(ref, "model_dump"):
        return bool(ref.model_dump(mode="json", exclude_none=True))

    if isinstance(ref, dict):
        return any(value is not None for value in ref.values())

    return True


def _validate_executable_reference_families(refs: Dict[str, Any]) -> None:
    families = {
        "workflow": (
            "workflow",
            "workflow_variant",
            "workflow_revision",
        ),
        "application": (
            "application",
            "application_variant",
            "application_revision",
        ),
        "evaluator": (
            "evaluator",
            "evaluator_variant",
            "evaluator_revision",
        ),
    }

    populated = [
        family_name
        for family_name, family_keys in families.items()
        if any(_has_reference_identity(refs.get(key)) for key in family_keys)
    ]

    if len(populated) > 1:
        _raise_bad_request(
            "Competing execution target references are not allowed. "
            "Provide exactly one of workflow, application, or evaluator "
            f"references; got {', '.join(populated)}."
        )


def _has_embed_markers(config: Any, _depth: int = 0) -> bool:
    """Check if a configuration contains any @ag.embed markers.

    Traverses the config recursively to detect object embeds (dict keys)
    or string embeds (substring tokens).

    Args:
        config: Configuration value to inspect
        _depth: Current recursion depth (guards against pathological inputs)

    Returns:
        True if any embed markers are found, False otherwise
    """
    if _depth > _EMBEDS_MAX_CHECKS:
        return False

    if isinstance(config, dict):
        if _AG_EMBED_MARKER in config:
            return True
        return any(_has_embed_markers(v, _depth + 1) for v in config.values())

    if isinstance(config, list):
        return any(_has_embed_markers(item, _depth + 1) for item in config)

    if isinstance(config, str):
        return _AG_EMBED_MARKER in config

    return False


async def resolve_revision(
    *,
    request: Optional[WorkflowInvokeRequest] = None,
    revision: Optional[WorkflowRevisionData] = None,
) -> Optional[WorkflowRevisionData]:
    """Resolve WorkflowRevisionData from multiple sources.

    Priority order:
    1. Provided revision parameter (direct, e.g. from workflow constructor)
    2. request.data.revision dict → coerced to WorkflowRevisionData
    3. RunningContext.revision dict → coerced to WorkflowRevisionData
    """
    if revision is not None:
        return revision

    if request and request.data and request.data.revision:
        rev_dict = request.data.revision
        # revision dict is the full WorkflowRevision dump; data sub-key holds the actual fields
        data_dict = rev_dict.get("data") if isinstance(rev_dict, dict) else None
        if data_dict:
            return WorkflowRevisionData(**data_dict)

    ctx = RunningContext.get()
    if ctx.revision:
        if isinstance(ctx.revision, WorkflowRevisionData):
            return ctx.revision
        if isinstance(ctx.revision, dict):
            # revision-shaped: {"data": {"uri": ...}} — or bare WorkflowRevisionData dict
            _data = ctx.revision.get("data") if "data" in ctx.revision else ctx.revision
            if _data:
                return WorkflowRevisionData(**_data)
    return None


async def resolve_handler(
    *,
    uri: Optional[str] = None,
):
    """Retrieve and validate a workflow handler by its URI.

    Looks up a registered handler function using the provided URI.
    Raises an exception if the URI is None or if no handler is found.

    Args:
        uri: The service URI identifying the handler to retrieve

    Returns:
        The resolved handler callable

    Raises:
        InvalidInterfaceURIV0Error: If uri is None or if no handler found for the URI
    """
    if uri is None:
        raise InvalidInterfaceURIV0Error(got="None")

    handler = retrieve_handler(uri)

    if handler is None:
        raise InvalidInterfaceURIV0Error(got=uri)

    return handler


def _merge_tracing_references(references: Optional[Dict[str, Any]]) -> None:
    if not references:
        return

    tracing_ctx = TracingContext.get()
    tracing_ctx.references = {
        **(tracing_ctx.references or {}),
        **references,
    }
    TracingContext.set(tracing_ctx)


def _merge_tracing_selector(selector: Optional[Dict[str, Any]]) -> None:
    if not selector:
        return

    tracing_ctx = TracingContext.get()
    tracing_ctx.selector = {
        **(tracing_ctx.selector or {}),
        **selector,
    }
    TracingContext.set(tracing_ctx)


async def resolve_references_with_info(
    *,
    request: WorkflowInvokeRequest,
    credentials: Optional[str] = None,
) -> tuple[
    Optional[WorkflowRevisionData],
    Optional[Dict[str, Any]],
    Optional[Dict[str, Any]],
]:
    """Resolve environment/workflow references by calling the API retrieve endpoint.

    When the request has references but no data.revision, calls
    POST /workflows/revisions/retrieve with resolve=True to hydrate
    the revision data (including configuration and URI).

    Args:
        request: The invoke request containing references to resolve
        credentials: API key for authentication

    Returns:
        A tuple of (resolved WorkflowRevisionData, retrieval references, selector
        dictionary). The selector dictionary is the `retrieval_info.selector` returned by the API
        (the environment slot that selected the target); it is None for direct,
        non-environment-backed retrievals.
    """
    if not request.references:
        return None, None, None

    _validate_executable_reference_families(request.references)

    try:
        if not ag.async_api:
            return None, None, None

        api_url = ag.async_api._client_wrapper._base_url

        headers = {}
        if credentials:
            headers["Authorization"] = credentials

        refs = request.references

        def _ref_dict(key: str) -> Optional[Dict[str, Any]]:
            ref = refs.get(key)
            if ref is None:
                return None
            if isinstance(ref, dict):
                return {k: v for k, v in ref.items() if v is not None}
            return ref.model_dump(mode="json", exclude_none=True)

        # "key" comes from request.selector.key only.
        key: Optional[str] = None
        if request.selector and request.selector.key:
            key = request.selector.key

        # Never resolve an archived workflow, variant, or revision into a live invoke.
        # Keep the caller's `flags.resolve`: a saved revision sent by reference must
        # resolve embeds the same way as one sent inline.
        resolve_flag = (request.flags or {}).get("resolve", True) is not False
        body: Dict[str, Any] = {"resolve": resolve_flag, "include_archived": False}

        application_mapping = [
            ("application_ref", "application"),
            ("application_variant_ref", "application_variant"),
            ("application_revision_ref", "application_revision"),
        ]
        evaluator_mapping = [
            ("evaluator_ref", "evaluator"),
            ("evaluator_variant_ref", "evaluator_variant"),
            ("evaluator_revision_ref", "evaluator_revision"),
        ]
        environment_mapping = [
            ("environment_ref", "environment"),
            ("environment_variant_ref", "environment_variant"),
            ("environment_revision_ref", "environment_revision"),
        ]
        workflow_mapping = [
            ("workflow_ref", "workflow"),
            ("workflow_variant_ref", "workflow_variant"),
            ("workflow_revision_ref", "workflow_revision"),
        ]

        has_application_refs = any(
            ref_key in refs for _, ref_key in application_mapping
        )
        has_evaluator_refs = any(ref_key in refs for _, ref_key in evaluator_mapping)
        has_environment_refs = any(
            ref_key in refs for _, ref_key in environment_mapping
        )
        has_application_revision_refs = any(
            ref_key in refs
            for ref_key in (
                "application_variant",
                "application_revision",
            )
        )

        def _request_retrieval_references() -> Dict[str, Any]:
            keys = [
                ref_key
                for _, ref_key in (
                    application_mapping
                    + evaluator_mapping
                    + environment_mapping
                    + workflow_mapping
                )
            ]
            return {key: value for key in keys if (value := _ref_dict(key))}

        def _revision_from_result(
            result: Dict[str, Any],
            response_key: str,
        ) -> tuple[
            Optional[WorkflowRevisionData],
            Optional[Dict[str, Any]],
            Optional[Dict[str, Any]],
        ]:
            revision = result.get(response_key)
            if not revision or not revision.get("data"):
                return None, None, None

            retrieval_info = result.get("retrieval_info") or {}
            retrieval_references = retrieval_info.get("references") or {}
            retrieval_selector = retrieval_info.get("selector")
            if not retrieval_references and has_environment_refs:
                retrieval_references = _request_retrieval_references()

            data = WorkflowRevisionData(**revision["data"])
            data._is_evaluator = bool((revision.get("flags") or {}).get("is_evaluator"))
            return (
                data,
                retrieval_references,
                retrieval_selector,
            )

        async def _raise_if_archived(
            *,
            url: str,
            req_body: Dict[str, Any],
            resp_key: str,
        ) -> None:
            """On a total miss, probe with archived entities included: distinguishes
            an archived target from a genuinely nonexistent one."""
            probe_response = await client.post(
                url,
                headers=headers,
                json={**req_body, "include_archived": True},
                timeout=30.0,
            )
            probe_response.raise_for_status()
            if probe_response.json().get(resp_key):
                raise ArchivedReferenceV0Error(refs=_request_retrieval_references())

        environment_backed_application_lookup = (
            has_application_refs
            and has_environment_refs
            and not has_application_revision_refs
        )

        if environment_backed_application_lookup:
            selected_mapping = environment_mapping
            application_ref = _ref_dict("application") or {}
            if not key and application_ref.get("slug"):
                key = f"{application_ref['slug']}.revision"
        elif has_application_refs:
            selected_mapping = application_mapping + environment_mapping
        elif has_evaluator_refs:
            selected_mapping = evaluator_mapping + environment_mapping
        else:
            selected_mapping = environment_mapping + workflow_mapping

        for field, ref_key in selected_mapping:
            d = _ref_dict(ref_key)
            if d is not None:
                body[field] = d

        if key:
            body["key"] = key

        if has_application_refs:
            retrieve_url = f"{api_url}/applications/revisions/retrieve"
            response_key = "application_revision"
        elif has_evaluator_refs:
            retrieve_url = f"{api_url}/evaluators/revisions/retrieve"
            response_key = "evaluator_revision"
        else:
            retrieve_url = f"{api_url}/workflows/revisions/retrieve"
            response_key = "workflow_revision"

        async with async_api_http_client(api_url) as client:
            response = await client.post(
                retrieve_url,
                headers=headers,
                json=body,
                timeout=30.0,
            )

            response.raise_for_status()
            result = response.json()

            revision, retrieval_references, retrieval_selector = _revision_from_result(
                result,
                response_key,
            )
            if revision:
                return revision, retrieval_references, retrieval_selector
            if has_application_refs:
                # Compatibility fallback for deployments where application retrieve
                # does not resolve but equivalent workflow retrieve does.
                fallback_body: Dict[str, Any] = {
                    "resolve": resolve_flag,
                    "include_archived": False,
                }
                application_to_workflow_mapping = [
                    ("workflow_ref", "application"),
                    ("workflow_variant_ref", "application_variant"),
                    ("workflow_revision_ref", "application_revision"),
                    ("environment_ref", "environment"),
                    ("environment_variant_ref", "environment_variant"),
                    ("environment_revision_ref", "environment_revision"),
                ]
                for field, ref_key in application_to_workflow_mapping:
                    d = _ref_dict(ref_key)
                    if d is not None:
                        fallback_body[field] = d
                if key:
                    fallback_body["key"] = key

                fallback_response = await client.post(
                    f"{api_url}/workflows/revisions/retrieve",
                    headers=headers,
                    json=fallback_body,
                    timeout=30.0,
                )
                fallback_response.raise_for_status()
                fallback_result = fallback_response.json()
                revision, retrieval_references, retrieval_selector = (
                    _revision_from_result(fallback_result, "workflow_revision")
                )
                if revision:
                    return revision, retrieval_references, retrieval_selector
            if has_evaluator_refs:
                # Compatibility fallback for deployments where evaluator retrieve
                # does not resolve but equivalent workflow retrieve does.
                fallback_body = {"resolve": resolve_flag, "include_archived": False}
                evaluator_to_workflow_mapping = [
                    ("workflow_ref", "evaluator"),
                    ("workflow_variant_ref", "evaluator_variant"),
                    ("workflow_revision_ref", "evaluator_revision"),
                    ("environment_ref", "environment"),
                    ("environment_variant_ref", "environment_variant"),
                    ("environment_revision_ref", "environment_revision"),
                ]
                for field, ref_key in evaluator_to_workflow_mapping:
                    d = _ref_dict(ref_key)
                    if d is not None:
                        fallback_body[field] = d
                if key:
                    fallback_body["key"] = key

                fallback_response = await client.post(
                    f"{api_url}/workflows/revisions/retrieve",
                    headers=headers,
                    json=fallback_body,
                    timeout=30.0,
                )
                fallback_response.raise_for_status()
                fallback_result = fallback_response.json()
                revision, retrieval_references, retrieval_selector = (
                    _revision_from_result(fallback_result, "workflow_revision")
                )
                if revision:
                    return revision, retrieval_references, retrieval_selector

            await _raise_if_archived(
                url=retrieve_url,
                req_body=body,
                resp_key=response_key,
            )

        return None, None, None

    except Exception:
        raise


async def resolve_references(
    *,
    request: WorkflowInvokeRequest,
    credentials: Optional[str] = None,
) -> Optional[WorkflowRevisionData]:
    revision, _, _ = await resolve_references_with_info(
        request=request,
        credentials=credentials,
    )
    return revision


async def resolve_embeds(
    *,
    parameters: Dict[str, Any],
    credentials: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Resolve @ag.embed references in parameters by calling the API.

    This function calls the API resolution endpoint to resolve any embedded
    references in the configuration parameters.

    Uses internal defaults for max_depth, max_embed_count, and error_policy.

    Args:
        parameters: Parameters dict that may contain embeds
        credentials: API key for authentication

    Returns:
        Resolved parameters dict with embeds inlined

    Raises:
        Exception: If resolution fails (based on internal error policy)
    """
    max_depth = _EMBEDS_MAX_DEPTH
    max_embed_count = _EMBEDS_MAX_COUNT
    error_policy = _EMBEDS_ERROR_POLICY
    try:
        if not ag.async_api:
            return parameters

        api_url = ag.async_api._client_wrapper._base_url

        headers = {}
        if credentials:
            headers["Authorization"] = credentials

        async with async_api_http_client(api_url) as client:
            response = await client.post(
                f"{api_url}/workflows/revisions/resolve",
                headers=headers,
                json={
                    "workflow_revision": {"data": {"parameters": parameters}},
                    "max_depth": max_depth,
                    "max_embeds": max_embed_count,
                    "error_policy": error_policy,
                },
                timeout=30.0,
            )

            try:
                response.raise_for_status()
            except httpx.HTTPStatusError as error:
                # A 4xx is the API refusing an embed in the caller's configuration: keep its
                # status and its detail, so the invoke does not answer 500 for it.
                if error.response.is_client_error:
                    _raise_api_refusal(error)
                raise
            result = response.json()

            revision = result.get("workflow_revision")
            if revision and revision.get("data"):
                return revision["data"].get("parameters", parameters)

        return parameters

    except Exception:
        if error_policy == "exception":
            raise
        return parameters


def _caller_supplied_configuration(request: WorkflowInvokeRequest) -> bool:
    """Whether the CALLER sent its own configuration on the invoke request.

    Only `data.parameters` (an inline config, e.g. the playground running an unsaved
    draft) and `data.revision` (a fully materialised revision) count. Deliberately does
    NOT consider the revision returned by `resolve_revision`: that falls back to
    `RunningContext.revision`, which the decorator pre-seeds with the service's
    REGISTERED DEFAULT configuration. Treating the default as caller intent makes a
    references-only invoke look "already configured", so its references are never
    hydrated and it silently runs the service default instead of the referenced
    revision's configuration.
    """
    if not request.data:
        return False

    return bool(request.data.parameters or request.data.revision)


def _retrieval_used_a_pinned_revision(references: Dict[str, Any]) -> bool:
    """Whether `resolve_references_with_info` looked the revision up by a pinned revision.

    It picks the family the same way: application, then evaluator, then workflow. An
    environment reference can select the revision instead, so it never counts as pinned,
    and neither does a pin in a family the lookup does not use.
    """
    if any(
        key in references
        for key in ("environment", "environment_variant", "environment_revision")
    ):
        return False

    if any(
        key in references
        for key in ("application", "application_variant", "application_revision")
    ):
        family = "application_revision"
    elif any(
        key in references
        for key in ("evaluator", "evaluator_variant", "evaluator_revision")
    ):
        family = "evaluator_revision"
    else:
        family = "workflow_revision"

    return has_pinned_revision_reference({family: references.get(family)})


def _is_code_execution_handler(
    handler: Any,
    uri: Optional[str] = None,
) -> bool:
    """Return True if *handler* (unwrapping bounded wrapper layers) or *uri* executes code."""
    if is_code_execution_uri(uri):
        return True

    if handler is None:
        return False

    code_handlers = {
        code_v0,
        getattr(code_v0, "__wrapped__", code_v0),
        auto_custom_code_run_v0,
        getattr(auto_custom_code_run_v0, "__wrapped__", auto_custom_code_run_v0),
    }

    current = handler
    seen: set[int] = set()
    for _ in range(_MAX_HANDLER_UNWRAP_DEPTH):
        if current is None:
            return False

        obj_id = id(current)
        if obj_id in seen:
            return False
        seen.add(obj_id)

        try:
            if current in code_handlers:
                return True
        except TypeError:
            if any(current is target for target in code_handlers):
                return True

        next_obj = None
        if isinstance(current, partial):
            next_obj = current.func
        else:
            obj_dict = getattr(current, "__dict__", None)
            if isinstance(obj_dict, dict) and "_fn" in obj_dict:
                fn_attr = obj_dict["_fn"]
                if callable(fn_attr) and fn_attr is not current:
                    next_obj = fn_attr
            if next_obj is None:
                wrapped_attr = getattr(current, "__wrapped__", None)
                if callable(wrapped_attr) and wrapped_attr is not current:
                    next_obj = wrapped_attr

        if next_obj is None:
            return False
        current = next_obj

    return False


async def _enforce_code_execution_permission(
    *,
    handler: Any,
    uri: Optional[str],
    hydrated_from_pinned_reference: bool,
) -> None:
    """Enforce `edit_evaluators` whenever code execution is not backed by a pinned reference.

    Stored code runs with `run_service` only when the service fetched it itself from
    a pinned revision reference (revision id or non-latest version). Inline code
    (`parameters.code` or a request-body `data.revision` carrying `script`) and
    unpinned references require `edit_evaluators`. In a process that serves HTTP, fails
    closed when auth is enabled and the per-request permission checker is missing or
    unavailable. A local SDK run (no server in the process) has no caller to check.
    """
    if hydrated_from_pinned_reference:
        return

    if not _is_code_execution_handler(handler, uri):
        return

    if not auth_module._AUTH_ENABLED:
        return

    checker = RoutingContext.get().check_permission
    if checker is None and not auth_module._SERVES_REQUESTS:
        return
    if not callable(checker):
        raise CodeExecutionPermissionV0Error()

    try:
        allowed = await checker("edit_evaluators")
    except Exception as exc:  # pylint: disable=broad-except
        raise CodeExecutionPermissionV0Error() from exc

    if allowed is not True:
        raise CodeExecutionPermissionV0Error()


def _refuse_header_mask(
    request: WorkflowInvokeRequest, exc: MaskedHeaderValueError
) -> None:
    log.warning(
        "[HEADERS] Refused a masked header value",
        header=repr(exc.name[:100]),
        references=request.references,
        **caller_fields(),
    )
    raise InvalidConfigurationParameterV0Error(
        path="parameters",
        expected="the header value",
        got=f"a hidden value for the header {exc.name[:100]!r}",
    ) from exc


def _refuse_header_masks(request: WorkflowInvokeRequest, value: Any) -> None:
    """Refuse a configuration that still holds a masked header value, so a mask is never
    sent to a server as a header value."""
    if not value:
        return
    try:
        restore_revision_data(value, priors=[])
    except MaskedHeaderValueError as exc:
        _refuse_header_mask(request, exc)


async def _may_edit_workflows() -> bool:
    """Whether the caller of this request holds `edit_workflows`. Without an answer, no."""
    if not auth_module._AUTH_ENABLED:
        return True
    checker = RoutingContext.get().check_permission
    if not callable(checker):
        return False
    try:
        return await checker("edit_workflows") is True
    except Exception:  # pylint: disable=broad-except
        return False


async def _restore_inline_header_masks(
    request: WorkflowInvokeRequest,
    *,
    registered_uri: Optional[str],
    credentials: Optional[str],
) -> None:
    """Put the stored value in place of each masked header value of the inline
    `parameters`, for a caller who may edit workflows.

    The API returns stored header values masked, so a client that runs a configuration it
    read, changed or not, sends the masks back. The stored value comes only from the
    revision the request's references name, read with the caller's own credential and with
    the URI this service registered, under the rule of a save: the same place, addresses,
    header name and mask (`restore_revision_data`). Any other mask is refused.
    """
    data = request.data
    if not data:
        return
    if isinstance(data.revision, dict):
        # A revision may come without the `data` level (`_extract_revision_field`).
        _refuse_header_masks(request, data.revision.get("data", data.revision))
    if not data.parameters or not has_masked_revision_data(
        {"parameters": data.parameters}
    ):
        return

    stored: Optional[Dict[str, Any]] = None
    if (
        request.references
        and not data.revision
        and registered_uri
        and await _may_edit_workflows()
    ):
        revision, _, _ = await resolve_references_with_info(
            # As stored: the value of an embed is no value of this revision.
            request=request.model_copy(
                update={"flags": {**(request.flags or {}), "resolve": False}}
            ),
            credentials=credentials,
        )
        if revision is not None and revision.uri == registered_uri:
            stored = revision.model_dump(mode="json", exclude_none=True)
    try:
        data.parameters = restore_revision_data(
            {**(stored or {}), "parameters": data.parameters},
            priors=[stored] if stored else [],
        )["parameters"]
    except MaskedHeaderValueError as exc:
        _refuse_header_mask(request, exc)


def _registered_uri(revision: Any) -> Optional[str]:
    """The URI of the revision the service registered in the running context."""
    if isinstance(revision, WorkflowRevisionData):
        return revision.uri
    if isinstance(revision, dict):
        data = revision.get("data") if "data" in revision else revision
        if isinstance(data, dict):
            uri = data.get("uri")
            return uri if isinstance(uri, str) else None
    return None


async def _enforce_agent_configuration_permission(
    *,
    uri: Optional[str],
    inline_configuration: bool,
    configuration_digest: Optional[str],
) -> None:
    """Enforce `edit_workflows` when the request carries an agent configuration.

    The agent configuration chooses the sandbox, the runner permissions, the tools and
    the model connection. A caller with `run_service` only may run a saved revision. The
    service knows one in two ways: it resolved the reference itself, or the API sent the
    revision inline and signed its digest into the run credential. The API compares that
    digest with `configuration_digest`, which covers what this run executes. Any other
    inline `parameters` or `revision` is an edit and needs `edit_workflows`. Fails closed
    like the code execution check, with its own error when the check gets no answer.
    """
    if not inline_configuration:
        return

    if not is_agent_uri(uri):
        return

    if not auth_module._AUTH_ENABLED:
        return

    checker = RoutingContext.get().check_permission
    if checker is None and not auth_module._SERVES_REQUESTS:
        return
    if not callable(checker):
        raise AgentConfigurationPermissionV0Error()

    try:
        allowed = await checker(
            "edit_workflows", configuration_digest=configuration_digest
        )
    except Exception as exc:  # pylint: disable=broad-except
        raise PermissionCheckUnavailableV0Error() from exc

    if allowed is not True:
        raise AgentConfigurationPermissionV0Error()


_TARGET_REFERENCE_KEYS = tuple(
    f"{family}{level}"
    for family in ("workflow", "application", "evaluator", "environment")
    for level in ("", "_variant", "_revision")
)


def _require_resolved_revision(
    *,
    references: Dict[str, Any],
    registered_uri: Optional[str],
    has_handler: bool,
) -> None:
    """Refuse a run whose references name a saved workflow that did not load.

    The platform's own handlers register a default configuration. It is not used in place
    of the named workflow: the run gets `UnresolvedReferenceV0Error`. Two cases keep the
    registered configuration, and neither can be an agent: a workflow the process defines
    in its own code, and a local run with no API to ask.
    """
    if not any(
        _has_reference_identity(references.get(key)) for key in _TARGET_REFERENCE_KEYS
    ):
        return
    if not is_agent_uri(registered_uri):
        if has_handler and is_user_custom_uri(registered_uri):
            return
        if not ag.async_api:
            return
    raise UnresolvedReferenceV0Error()


class ResolverMiddleware:
    """Middleware that resolves workflow components before execution.

    This middleware is responsible for resolving critical components needed
    to execute a workflow:

    1. **Interface**: The WorkflowServiceInterface containing the service URI and schemas
    2. **Configuration**: Configuration parameters for the workflow
    3. **Embeds**: Resolves @ag.embed references in configuration (if resolve=True)
    4. **Handler**: The actual callable function that implements the workflow logic

    The middleware resolves these components from various sources (request, context, registry)
    and stores them in the RunningContext for downstream middleware and the handler to use.
    It also ensures the request.data.parameters is populated for the workflow execution.
    """

    async def __call__(
        self,
        request: WorkflowInvokeRequest,
        call_next: Callable[[WorkflowInvokeRequest], Any],
    ):
        ctx = RunningContext.get()
        # The URI the service registered, before the caller's revision can replace it.
        registered_uri = _registered_uri(ctx.revision)
        await _restore_inline_header_masks(
            request,
            registered_uri=registered_uri,
            credentials=ctx.credentials or request.credentials,
        )
        inline_configuration = _caller_supplied_configuration(request)
        revision = await resolve_revision(request=request)

        # Hydration intent is decided purely by what the CALLER sent. `revision` cannot
        # take part in this decision: it falls back to the decorator's registered default
        # configuration, which would make every references-only invoke look configured.
        needs_reference_hydration = bool(
            request.references and not _caller_supplied_configuration(request)
        )

        # Resolve references (env/workflow/application refs → revision) when needed
        hydrated_from_pinned_reference = False
        if needs_reference_hydration:
            existing_revision = revision
            (
                hydrated_revision,
                retrieval_references,
                retrieval_selector,
            ) = await resolve_references_with_info(
                request=request,
                credentials=ctx.credentials or request.credentials,
            )
            _merge_tracing_references(retrieval_references)
            _merge_tracing_selector(retrieval_selector)
            if hydrated_revision is not None and _retrieval_used_a_pinned_revision(
                request.references
            ):
                hydrated_from_pinned_reference = True
            if hydrated_revision is None:
                _require_resolved_revision(
                    references=request.references,
                    registered_uri=registered_uri,
                    has_handler=ctx.handler is not None,
                )
            revision = hydrated_revision or existing_revision

        # The agent path runs agent revisions only. The expected URI is an agent URI; a
        # revision of another kind is refused.
        if (
            is_agent_uri(registered_uri)
            and revision is not None
            and not is_agent_uri(revision.uri)
            and (needs_reference_hydration or revision.uri)
        ):
            raise NotAnAgentV0Error()

        # Seed from the URI's registered default configuration LAST, so the default only
        # fills a revision that is still unconfigured — after a hydration attempt has been
        # made and come back empty (or failed).
        revision = seed_empty_parameters_from_configuration(revision)

        if not request.data:
            request.data = WorkflowRequestData()

        # Resolve @ag.embed references in the parameters that actually drive the handler.
        # The effective source is the inline `request.data.parameters` when the caller sent
        # them (the playground running an unsaved config — `revision` is None there), otherwise
        # the revision's. Handle each source explicitly and write back only what was resolved.
        # The embed resolver walks arrays, so an `@ag.embed` inside `parameters.skills[i]`
        # resolves on either path.
        resolve_flag = (request.flags or {}).get("resolve", True)
        # Strip so the handler never sees a middleware-owned flag.
        if request.flags and "resolve" in request.flags:
            request.flags = {k: v for k, v in request.flags.items() if k != "resolve"}
        # A saved agent runs with its embeds resolved and is saved as a workflow. A run with
        # raw embeds, or of an agent that carries the evaluator mark, counts as the caller's
        # own configuration and needs `edit_workflows`.
        not_a_saved_agent = bool(
            needs_reference_hydration
            and revision
            and (
                revision._is_evaluator
                or (not resolve_flag and may_hold_embed(revision.parameters))
            )
        )

        if request.data.parameters:
            if resolve_flag and _has_embed_markers(request.data.parameters):
                request.data.parameters = await resolve_embeds(
                    parameters=request.data.parameters,
                    credentials=ctx.credentials or request.credentials,
                )
        elif revision and revision.parameters:
            if resolve_flag and _has_embed_markers(revision.parameters):
                revision.parameters = await resolve_embeds(
                    parameters=revision.parameters,
                    credentials=ctx.credentials or request.credentials,
                )
            request.data.parameters = revision.parameters

        # An embed never brings a header value along, and a read without the grant returns
        # masks: neither may reach a server.
        _refuse_header_masks(request, {"parameters": request.data.parameters})

        # Keep a handler the decorator already installed (local handler or remote
        # forwarder); only resolve from the URI registry for pure URI dispatch.
        # A URL-backed custom hook has no local handler, so its URI would resolve
        # to the raising registry stub — forward it remotely instead.
        # A custom hook with no URL is a user misconfiguration: raise a clear
        # error rather than letting it fall through to the internal stub.
        uri = revision.uri if revision else None
        if ctx.handler is None and _is_custom_hook_uri(uri):
            if not (revision and revision.url):
                raise MissingConfigurationParameterV0Error(
                    path="url",
                )
            handler = remote_forward_v0
        else:
            handler = ctx.handler or await resolve_handler(uri=uri)

        await _enforce_code_execution_permission(
            handler=handler,
            uri=uri,
            hydrated_from_pinned_reference=hydrated_from_pinned_reference,
        )
        await _enforce_agent_configuration_permission(
            uri=uri if is_agent_uri(uri) else registered_uri,
            inline_configuration=inline_configuration or not_a_saved_agent,
            # Over the final values: these parameters are the ones the handler gets.
            configuration_digest=(
                run_configuration_digest(
                    revision=revision,
                    parameters=request.data.parameters,
                    references=request.references,
                    run_id=(request.meta or {}).get("gateway_run_id"),
                )
                if inline_configuration
                else None
            ),
        )

        ctx.revision = (
            {"data": revision.model_dump(mode="json", exclude_none=True)}
            if revision
            else None
        )
        ctx.handler = handler

        TracingContext.get().parameters = request.data.parameters

        return await call_next(request)
