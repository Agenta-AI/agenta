import asyncio
import json
from collections.abc import Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple
from uuid import UUID

import httpx
from agenta.sdk.engines.running.utils import is_agent_uri
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from starlette.datastructures import Headers
from starlette.responses import Response
from starlette.types import Receive, Scope, Send

from oss.src.apis.fastapi.access.router import (
    mint_run_credential,
    verify_permission_checks,
)
from oss.src.core.access.context import get_request_access
from oss.src.core.access.dtos import RequestCredentialKind
from oss.src.core.gateways.cleanup import run_shielded
from oss.src.core.gateways.dtos import no_cookie_jar
from oss.src.middlewares.auth import SECRET_RESOLVE_GRANT
from oss.src.middlewares.prefix import ORIGINAL_RAW_PATH_SCOPE_KEY
from oss.src.utils.env import env
from oss.src.utils.helpers import parse_url
from oss.src.utils.logging import get_module_logger

if TYPE_CHECKING:
    from oss.src.core.workflows.service import WorkflowsService

log = get_module_logger(__name__)

ALLOWED_SERVICES_PATHS: frozenset[str] = frozenset(
    {
        "invoke",
        "agent/v0/invoke",
        "chat/v0/invoke",
        "completion/v0/invoke",
        "code/v0/invoke",
        "hook/v0/invoke",
        "mock/v0/invoke",
        "match/v0/invoke",
        "llm/v0/invoke",
        "auto_exact_match/v0/invoke",
        "auto_regex_test/v0/invoke",
        "field_match_test/v0/invoke",
        "json_multi_field_match/v0/invoke",
        "auto_webhook_test/v0/invoke",
        "auto_custom_code_run/v0/invoke",
        "auto_ai_critique/v0/invoke",
        "auto_starts_with/v0/invoke",
        "auto_ends_with/v0/invoke",
        "auto_contains/v0/invoke",
        "auto_contains_any/v0/invoke",
        "auto_contains_all/v0/invoke",
        "auto_contains_json/v0/invoke",
        "auto_json_diff/v0/invoke",
        "auto_levenshtein_distance/v0/invoke",
        "auto_similarity_match/v0/invoke",
        "auto_semantic_similarity/v0/invoke",
    }
)

# Map to static literals so outbound URLs never interpolate raw caller input.
_ALLOWED_SERVICES_PATHS_MAP: Dict[str, str] = {
    path: path for path in ALLOWED_SERVICES_PATHS
}

_SERVICES_INVOKE_PREFIX = "/services/invoke/"
_AGENT_SERVICES_PATH = "agent/v0/invoke"
_FORBIDDEN_RAW_SUFFIX_TOKENS = ("..", "//", "\\", "%2e", "%2f", "%5c")

_HOP_BY_HOP_HEADERS: frozenset[bytes] = frozenset(
    {
        b"connection",
        b"keep-alive",
        b"proxy-authenticate",
        b"proxy-authorization",
        b"te",
        b"trailer",
        b"transfer-encoding",
        b"upgrade",
    }
)

_STRIPPED_REQUEST_HEADERS: frozenset[bytes] = _HOP_BY_HOP_HEADERS | frozenset(
    {
        b"authorization",
        b"x-ag-credentials",
        b"cookie",
        b"x-agenta-runtime-key",
        b"host",
        b"content-length",
        b"accept-encoding",
    }
)

_STRIPPED_RESPONSE_HEADERS: frozenset[bytes] = _HOP_BY_HOP_HEADERS | frozenset(
    {
        b"content-length",
        b"content-encoding",
    }
)


def original_raw_path_from_scope(scope: Mapping[str, Any]) -> Optional[bytes]:
    raw = scope.get(ORIGINAL_RAW_PATH_SCOPE_KEY)
    if raw is None:
        raw = scope.get("raw_path")
    if isinstance(raw, bytearray):
        return bytes(raw)
    return raw if isinstance(raw, bytes) else None


def resolve_services_target_url(
    services_path: str,
    *,
    raw_path: Optional[bytes] = None,
) -> Optional[str]:
    canonical = _ALLOWED_SERVICES_PATHS_MAP.get(services_path)
    if canonical is None:
        return None

    if raw_path is not None:
        raw_text = raw_path.decode("latin-1")
        while raw_text.startswith("/api/"):
            raw_text = raw_text[len("/api") :]

        if not raw_text.startswith(_SERVICES_INVOKE_PREFIX):
            return None

        raw_suffix = raw_text[len(_SERVICES_INVOKE_PREFIX) :]
        raw_suffix_lower = raw_suffix.lower()
        if raw_suffix != canonical or any(
            token in raw_suffix_lower for token in _FORBIDDEN_RAW_SUFFIX_TOKENS
        ):
            return None

    base = parse_url(env.agenta.services_url).rstrip("/")
    return f"{base}/{canonical}"


def runs_inline_agent_config(services_path: str, raw_body: bytes) -> bool:
    """Whether the body runs an agent with the caller's own configuration.

    That needs `edit_workflows`: the configuration sets the sandbox, the runner
    permissions, the tools and the model connection. An agent is named by the agent
    path, or on any path by the URI of the revision in the body, because a service runs
    the handler its revision names. A body this cannot read counts as inline
    configuration.
    """
    try:
        body = json.loads(raw_body or b"{}")
    except (ValueError, RecursionError):
        return True
    if not isinstance(body, dict):
        return True

    data = body.get("data")
    if data is None:
        return False
    if not isinstance(data, dict):
        return True

    revision = data.get("revision")
    if not (revision or data.get("parameters")):
        return False
    if services_path == _AGENT_SERVICES_PATH:
        return True
    if not revision:
        return False
    if not isinstance(revision, dict):
        return True

    # The services read a revision in both forms, with and without a `data` level.
    revision_data = revision.get("data") if "data" in revision else revision
    if not revision_data:
        return False
    if not isinstance(revision_data, dict):
        return True
    return is_agent_uri(revision_data.get("uri"))


def _connection_nominated_headers(
    raw_headers: Sequence[Tuple[bytes, bytes]],
) -> set[bytes]:
    nominated: set[bytes] = set()
    for name, value in raw_headers:
        if name.lower() == b"connection":
            for token in value.split(b","):
                cleaned = token.strip().lower()
                if cleaned:
                    nominated.add(cleaned)
    return nominated


def forward_request_headers(
    headers: Headers | httpx.Headers,
    *,
    credentials: str,
) -> List[Tuple[bytes, bytes]]:
    raw_headers = headers.raw
    stripped = _STRIPPED_REQUEST_HEADERS | _connection_nominated_headers(raw_headers)

    outbound: List[Tuple[bytes, bytes]] = []
    for name, value in raw_headers:
        if name.lower() in stripped:
            continue
        outbound.append((name, value))

    outbound.append((b"Authorization", credentials.encode("latin-1")))
    outbound.append((b"Accept-Encoding", b"identity"))
    return outbound


def forward_response_headers(
    headers: Headers | httpx.Headers,
) -> List[Tuple[bytes, bytes]]:
    raw_headers = headers.raw
    stripped = _STRIPPED_RESPONSE_HEADERS | _connection_nominated_headers(raw_headers)

    outbound: List[Tuple[bytes, bytes]] = []
    for name, value in raw_headers:
        lower_name = name.lower()
        if lower_name in stripped:
            continue
        outbound.append((lower_name, value))

    return outbound


def build_services_request(
    client: httpx.AsyncClient,
    *,
    target_url: str,
    raw_query: Optional[str | bytes],
    headers: Headers | httpx.Headers,
    credentials: str,
    body: bytes,
) -> httpx.Request:
    query_text = (
        raw_query.decode("latin-1")
        if isinstance(raw_query, (bytes, bytearray))
        else (raw_query or "")
    )
    url = f"{target_url}?{query_text}" if query_text else target_url
    outbound_headers = forward_request_headers(headers, credentials=credentials)
    return client.build_request(
        "POST",
        url,
        content=body,
        headers=outbound_headers,
    )


def _default_client_factory() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=httpx.Timeout(connect=30.0, read=None, write=30.0, pool=30.0),
        follow_redirects=False,
        cookies=no_cookie_jar(),
    )


async def _wait_for_disconnect(request: Request) -> None:
    while True:
        message = await request.receive()
        if message.get("type") == "http.disconnect":
            return


async def _close_upstream(
    upstream_response: Optional[httpx.Response],
    client: httpx.AsyncClient,
    *,
    tasks: tuple[Optional[asyncio.Task[Any]], ...] = (),
) -> None:
    for task in tasks:
        if task is not None and not task.done():
            task.cancel()

    async def _close() -> None:
        try:
            for task in tasks:
                if task is not None:
                    try:
                        await task
                    except (asyncio.CancelledError, Exception):
                        pass
            if upstream_response is not None:
                await upstream_response.aclose()
        finally:
            await client.aclose()

    await run_shielded(_close())


def _shield_response_aclose(upstream_response: httpx.Response) -> None:
    original_aclose = upstream_response.aclose
    close_task: Optional[asyncio.Task[None]] = None
    error_propagated = False

    async def _shielded_aclose() -> None:
        nonlocal close_task, error_propagated
        if close_task is None:
            close_task = asyncio.create_task(original_aclose())
        try:
            await run_shielded(close_task)
        except Exception:
            if error_propagated:
                return
            error_propagated = True
            raise

    upstream_response.aclose = _shielded_aclose  # type: ignore[method-assign]


class _ProxyStreamingResponse(Response):
    def __init__(
        self,
        *,
        upstream_response: httpx.Response,
        client: httpx.AsyncClient,
        disconnect_task: asyncio.Task[None],
        services_path: str,
    ) -> None:
        _shield_response_aclose(upstream_response)
        self.status_code = upstream_response.status_code
        self.raw_headers = forward_response_headers(upstream_response.headers)
        self.body = b""
        self.background = None
        self._upstream_response = upstream_response
        self._client = client
        self._disconnect_task = disconnect_task
        self._services_path = services_path

    async def _stream_body(self, send: Send) -> None:
        try:
            async for chunk in self._upstream_response.aiter_bytes():
                if chunk:
                    await send(
                        {
                            "type": "http.response.body",
                            "body": chunk,
                            "more_body": True,
                        }
                    )
        except httpx.HTTPError as exc:
            log.warning(
                "Services upstream stream failed",
                path=self._services_path,
                error=type(exc).__name__,
            )
            raise

        await send(
            {
                "type": "http.response.body",
                "body": b"",
                "more_body": False,
            }
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        stream_task: Optional[asyncio.Task[None]] = None
        try:
            await send(
                {
                    "type": "http.response.start",
                    "status": self.status_code,
                    "headers": self.raw_headers,
                }
            )
            stream_task = asyncio.create_task(self._stream_body(send))
            done, _ = await asyncio.wait(
                {stream_task, self._disconnect_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            if stream_task in done:
                stream_task.result()
        finally:
            await _close_upstream(
                self._upstream_response,
                self._client,
                tasks=(stream_task, self._disconnect_task),
            )


def _has_secret_credential_header(headers: Headers | httpx.Headers) -> bool:
    for name, value in headers.raw:
        if name.lower() in (b"authorization", b"x-ag-credentials"):
            if value.lstrip().lower().startswith(b"secret "):
                return True
    return False


def _log_unreachable(request: httpx.Request, exc: Exception) -> None:
    log.warning(
        "[services] The API cannot reach AGENTA_SERVICES_URL",
        host=request.url.host,
        port=request.url.port,
        error=type(exc).__name__,
    )


async def _require_services_invoke_target(
    request: Request,
    services_path: str,
) -> str:
    access = get_request_access()
    if (
        access is None
        or access.credential_kind
        not in (
            RequestCredentialKind.BEARER_SESSION,
            RequestCredentialKind.API_KEY,
        )
        or getattr(request.state, "credential_kind", None)
        == RequestCredentialKind.RUN_CREDENTIAL
        or _has_secret_credential_header(request.headers)
    ):
        raise HTTPException(status_code=401, detail="Unauthorized")

    target_url = resolve_services_target_url(
        services_path,
        raw_path=original_raw_path_from_scope(request.scope),
    )
    if target_url is None:
        raise HTTPException(status_code=404, detail="Not Found")

    return target_url


class ServicesRouter:
    def __init__(
        self,
        *,
        workflows_service: Optional["WorkflowsService"] = None,
        client_factory: Optional[Callable[[], httpx.AsyncClient]] = None,
    ) -> None:
        self.workflows_service = workflows_service
        self._client_factory = client_factory or _default_client_factory
        self.router = APIRouter()

        self.router.add_api_route(
            "/invoke/{services_path:path}",
            self.invoke_service,
            methods=["POST"],
            operation_id="invoke_service",
        )

    async def invoke_service(
        self,
        request: Request,
        services_path: str,
        project_id: Optional[str] = Query(None),
        scope_type: Optional[str] = Query(None),
        scope_id: Optional[UUID] = Query(None),
        workflow_id: Optional[UUID] = Query(None),
        item_keys: Optional[List[str]] = Query(None),
        session_id: Optional[str] = Query(None),
        target_url: str = Depends(_require_services_invoke_target),
    ) -> Response:
        await verify_permission_checks(
            request,
            action="run_service",
            resource_type="service",
            scope_type=scope_type,
            scope_id=scope_id,
        )

        raw_body = await request.body()
        if runs_inline_agent_config(services_path, raw_body):
            await verify_permission_checks(
                request,
                action="edit_workflows",
                resource_type="service",
                scope_type=scope_type,
                scope_id=scope_id,
            )

        credentials = await mint_run_credential(
            request,
            grants=[SECRET_RESOLVE_GRANT],
            workflows_service=self.workflows_service,
            workflow_id=workflow_id,
            item_keys=item_keys,
            session_id=session_id,
        )

        client = self._client_factory()
        handed_off = False
        upstream_response: Optional[httpx.Response] = None
        send_task: Optional[asyncio.Task[httpx.Response]] = None
        disconnect_task: Optional[asyncio.Task[None]] = None
        try:
            upstream_request = build_services_request(
                client,
                target_url=target_url,
                raw_query=request.url.query,
                headers=request.headers,
                credentials=credentials,
                body=raw_body,
            )
            send_task = asyncio.create_task(client.send(upstream_request, stream=True))
            disconnect_task = asyncio.create_task(_wait_for_disconnect(request))
            done, _ = await asyncio.wait(
                {send_task, disconnect_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            if disconnect_task in done:
                return Response(status_code=499)

            try:
                upstream_response = send_task.result()
            except httpx.TimeoutException as exc:
                if isinstance(exc, httpx.ConnectTimeout):
                    _log_unreachable(upstream_request, exc)
                raise HTTPException(
                    status_code=504,
                    detail="Services request timed out.",
                ) from exc
            except httpx.NetworkError as exc:
                _log_unreachable(upstream_request, exc)
                raise HTTPException(
                    status_code=503,
                    detail="Services unavailable.",
                ) from exc
            except httpx.HTTPError as exc:
                raise HTTPException(
                    status_code=502,
                    detail="Services request failed.",
                ) from exc

            response = _ProxyStreamingResponse(
                upstream_response=upstream_response,
                client=client,
                disconnect_task=disconnect_task,
                services_path=services_path,
            )
            handed_off = True
            return response
        finally:
            if not handed_off:
                if (
                    upstream_response is None
                    and send_task is not None
                    and send_task.done()
                    and not send_task.cancelled()
                    and send_task.exception() is None
                ):
                    upstream_response = send_task.result()
                await _close_upstream(
                    upstream_response,
                    client,
                    tasks=(send_task, disconnect_task),
                )
