from os import getenv

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp
from starlette.middleware.base import BaseHTTPMiddleware

import agenta as ag
from agenta.sdk.utils.logging import (
    AGENTA_LOG_FORMAT,
    GOOGLE_CLOUD_PROJECT,
    capture_warnings_as_json,
    format_server_logs,
    get_module_logger,
)
from agenta.sdk.decorators.routing import (
    create_app,
    apply_invoke_prelude,
    admit_session_input,
    forward_user_invoke,
    record_inband_approval_answers,
    get_request_tracing_context,
    handle_invoke_success,
    handle_invoke_failure,
    handle_inspect_success,
    handle_inspect_failure,
)
from agenta.sdk.decorators.running import invoke_workflow, inspect_workflow
from agenta.sdk.models.workflows import WorkflowInvokeRequest, WorkflowInspectRequest
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.tracing import tracing_context_manager
from agenta.sdk.engines.tracing.server import instrument_fastapi, setup_server_tracing
from agenta.sdk.litellm.egress import require_litellm_egress_guard
from agenta.sdk.engines.running.runners.registry import require_sandboxed_code_runner
from agenta.sdk.litellm.literals import require_secret_references_restricted
from agenta.sdk.litellm.mocks import MOCKS
from agenta.sdk.middlewares.routing.forwarding import ForwardStreamErrorMiddleware
from agenta.sdk.middlewares.running.vault import (
    drop_host_aws_credentials,
    drop_host_alternate_provider_keys,
    drop_host_azure_credentials,
    env_provider_keys_enabled,
    hold_env_provider_keys,
)
from oss.src import forward_user_runs_enabled
from oss.src.managed import (
    builtin_auto_ai_critique_app,
    builtin_auto_contains_all_app,
    builtin_auto_contains_any_app,
    builtin_auto_contains_app,
    builtin_auto_contains_json_app,
    builtin_auto_custom_code_run_app,
    builtin_auto_ends_with_app,
    builtin_auto_exact_match_app,
    builtin_auto_json_diff_app,
    builtin_auto_levenshtein_distance_app,
    builtin_auto_regex_test_app,
    builtin_auto_semantic_similarity_app,
    builtin_auto_similarity_match_app,
    builtin_auto_starts_with_app,
    builtin_auto_webhook_test_app,
    builtin_field_match_test_app,
    builtin_json_multi_field_match_app,
    builtin_llm_app,
    builtin_match_app,
    custom_code_app,
    custom_hook_app,
    custom_mock_app,
)
from oss.src.chat import chat_v0_app
from oss.src.completion import completion_v0_app
from oss.src.agent import agent_v0_app
from entrypoints.legacy import register_legacy_routes
from entrypoints.prefix import strip_prefix_outermost


ag.init()

log = get_module_logger(__name__)

format_server_logs()

# With AGENTA_UNSANDBOXED_CODE_ALLOWED turned off, evaluator code runs only in a sandbox. Fail
# at start, not at the first evaluator call.
require_sandboxed_code_runner()

if AGENTA_LOG_FORMAT == "json":
    capture_warnings_as_json(GOOGLE_CLOUD_PROJECT)

# A call that carries no provider key of its own must not pick one up from this process's
# environment. The keys stay available to requests only where the vault allows them.
_held_env_provider_keys = hold_env_provider_keys()
if _held_env_provider_keys and not env_provider_keys_enabled():
    log.warning(
        "Provider keys in the services environment are not used: requests run on the "
        "project's own keys. Set AGENTA_SERVICES_ENV_PROVIDER_KEYS_ENABLED=true to let "
        "every project use them.",
        names=_held_env_provider_keys,
    )

_dropped_host_aws_credentials = drop_host_aws_credentials()
if _dropped_host_aws_credentials:
    log.warning(
        "AWS credentials in the services environment are not used: Bedrock and "
        "SageMaker calls run on the connection's own credentials. Set "
        "AGENTA_SERVICES_ENV_PROVIDER_KEYS_ENABLED=true to let connections without "
        "keys use them.",
        names=_dropped_host_aws_credentials,
    )

_dropped_host_alternate_keys = drop_host_alternate_provider_keys()
if _dropped_host_alternate_keys:
    log.warning(
        "Provider keys under other names in the services environment are not used.",
        names=_dropped_host_alternate_keys,
    )

_dropped_host_azure_credentials = drop_host_azure_credentials()
if _dropped_host_azure_credentials:
    log.warning(
        "Azure identity settings in the services environment are not used: Azure "
        "calls run on the connection's own key.",
        names=_dropped_host_azure_credentials,
    )

# Provider settings come from project data, so litellm must not read `os.environ/` or `oidc/`
# names in them as references to this process's environment, files or identity tokens.
require_secret_references_restricted()

# litellm connects only to checked addresses and follows no redirect to another host.
require_litellm_egress_guard()


# ---------------------------------------------------------------------------
# MockMiddleware — honors ?mock=<name> for credit-free uptime probes
# ---------------------------------------------------------------------------


class MockMiddleware(BaseHTTPMiddleware):
    """Short-circuit litellm calls to a canned response when `?mock=<name>` is
    present and matches a known mock. Used by hyperping to probe the invoke
    pipeline without consuming LLM credits."""

    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)

    async def dispatch(self, request: Request, call_next):
        mock = request.query_params.get("mock")
        if mock and mock in MOCKS:
            with routing_context_manager(RoutingContext(mock=mock)):
                return await call_next(request)
        return await call_next(request)


# ---------------------------------------------------------------------------
# /services — dispatch endpoints (invoke/inspect by URI)
# ---------------------------------------------------------------------------

services_app = create_app(forward_user_runs=forward_user_runs_enabled())


@services_app.post("/invoke")
async def services_invoke(req: Request, request: WorkflowInvokeRequest):
    auth_state = getattr(req.state, "auth", None)
    if isinstance(auth_state, dict) and auth_state.get("forward") is True:
        return await forward_user_invoke(req, request)

    credentials = req.state.auth.get("credentials")
    apply_invoke_prelude(req, request)
    try:
        if not await record_inband_approval_answers(req, request):
            admission_response = await admit_session_input(req, request, credentials)
            if admission_response is not None:
                return admission_response
        with tracing_context_manager(get_request_tracing_context(req)):
            response = await invoke_workflow(request=request, credentials=credentials)
        return await handle_invoke_success(req, response)
    except Exception as exception:
        return await handle_invoke_failure(exception)


@services_app.post("/inspect")
async def services_inspect(req: Request, request: WorkflowInspectRequest):
    credentials = req.state.auth.get("credentials")
    try:
        result = await inspect_workflow(request=request, credentials=credentials)
        return await handle_inspect_success(result)
    except Exception as exception:
        return await handle_inspect_failure(exception)


# ---------------------------------------------------------------------------
# Main app — mounts all sub-apps
# ---------------------------------------------------------------------------

app = FastAPI(
    openapi_url=None,
    docs_url=None,
    redoc_url=None,
)


def _extra_allowed_origins() -> list:
    raw = getenv("AGENTA_SERVICES_ALLOWED_ORIGINS", "")
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


app.add_middleware(MockMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://localhost:3001",
        "http://0.0.0.0:3000",
        "http://0.0.0.0:3001",
        # A dev stack may serve the web app from a different origin than this service, and the
        # browser then needs that origin allowed here. Comma-separated; empty everywhere else.
        *_extra_allowed_origins(),
    ],
    allow_origin_regex=r"https://.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

if forward_user_runs_enabled():
    app.add_middleware(ForwardStreamErrorMiddleware)


@app.get("/health")
async def health():
    return {"status": "ok"}


app.mount("/chat/v0", chat_v0_app)
app.mount("/completion/v0", completion_v0_app)
app.mount("/agent/v0", agent_v0_app)

register_legacy_routes(
    app=app,
    services=("chat", "completion"),
    paths=("generate_deployed", "run", "generate", "test"),
    target_version="v0",
)
#
app.mount("/code/v0", custom_code_app)
app.mount("/hook/v0", custom_hook_app)
app.mount("/mock/v0", custom_mock_app)
app.mount("/match/v0", builtin_match_app)
app.mount("/llm/v0", builtin_llm_app)
app.mount("/auto_exact_match/v0", builtin_auto_exact_match_app)
app.mount("/auto_regex_test/v0", builtin_auto_regex_test_app)
app.mount("/field_match_test/v0", builtin_field_match_test_app)
app.mount("/json_multi_field_match/v0", builtin_json_multi_field_match_app)
app.mount("/auto_webhook_test/v0", builtin_auto_webhook_test_app)
app.mount("/auto_custom_code_run/v0", builtin_auto_custom_code_run_app)
app.mount("/auto_ai_critique/v0", builtin_auto_ai_critique_app)
app.mount("/auto_starts_with/v0", builtin_auto_starts_with_app)
app.mount("/auto_ends_with/v0", builtin_auto_ends_with_app)
app.mount("/auto_contains/v0", builtin_auto_contains_app)
app.mount("/auto_contains_any/v0", builtin_auto_contains_any_app)
app.mount("/auto_contains_all/v0", builtin_auto_contains_all_app)
app.mount("/auto_contains_json/v0", builtin_auto_contains_json_app)
app.mount("/auto_json_diff/v0", builtin_auto_json_diff_app)
app.mount("/auto_levenshtein_distance/v0", builtin_auto_levenshtein_distance_app)
app.mount("/auto_similarity_match/v0", builtin_auto_similarity_match_app)
app.mount("/auto_semantic_similarity/v0", builtin_auto_semantic_similarity_app)
#
# Mount dispatch LAST so "/" only catches /invoke and /inspect after specific mounts
app.mount("/", services_app)


# Off unless AGENTA_SERVER_TRACING_ENDPOINT is set; separate from product tracing.
if setup_server_tracing(
    service_name="agenta-services",
    endpoint=getenv("AGENTA_SERVER_TRACING_ENDPOINT"),
    sample_ratio=getenv("AGENTA_SERVER_TRACING_SAMPLE_RATIO"),
):
    instrument_fastapi(app)

# Outermost, after the instrumentation: a managed ingress forwards the public `/services`
# prefix verbatim, so normalize the path before anything else looks at it, the request
# span's route lookup included.
strip_prefix_outermost(app)


if __name__ == "__main__":
    from uvicorn import run

    run(
        "entrypoints.main:app",
        host="0.0.0.0",
        port=8080,
        reload=True,
        reload_dirs=[".", "/sdk"],
        reload_excludes=["**/tests/**", "/sdk/tests"],
    )
