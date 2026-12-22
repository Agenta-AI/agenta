"""Build provider authentication headers without modifying request bodies."""

import asyncio
import hashlib
import json
import math
import time
from contextlib import asynccontextmanager
from typing import (
    Any,
    AsyncIterator,
    Callable,
    Coroutine,
    Dict,
    List,
    Optional,
    Tuple,
)

import httpx

from oss.src.core.gateways.egress import (
    EgressRefusedError,
    EgressTarget,
    classify_transport_error,
    egress_client,
    open_egress,
)
from oss.src.core.gateways.llms.dtos import (
    LLMDeploymentKind,
    LLMProtocol,
    LLMResolvedRoute,
)
from oss.src.core.gateways.llms.types import LLMUpstreamError
from oss.src.core.gateways.policy.dtos import ResolvedSecret
from oss.src.core.gateways.policy.types import SecretInvalidError
from oss.src.core.secrets.enums import SecretKind
from oss.src.utils.env import env

# Direct providers with non-standard authentication headers.
_DIRECT_AUTH_HEADERS: Dict[str, Tuple[str, str]] = {
    "anthropic": ("x-api-key", ""),
}
_DEFAULT_AUTH_HEADER: Tuple[str, str] = ("Authorization", "Bearer ")


def _secret_key(secret: ResolvedSecret) -> Optional[str]:
    """The record's API key.

    A custom provider saved from the UI keeps its key in `extras["api_key"]`, not in
    `provider.key` (`web/packages/agenta-entities/src/secret/core/transforms.ts`). The SDK's
    direct path reads it there too (`platform/connections.py`), and `api_key` is classified
    as credential material in the shared extras vocabulary. Reading only `provider.key` sent
    such a connection's calls with no key, and the upstream answered 401.
    """
    data = secret.secret.data
    if secret.secret.kind == SecretKind.PROVIDER_KEY:
        return data.provider.key
    if secret.secret.kind == SecretKind.CUSTOM_PROVIDER:
        return data.provider.key or (data.provider.extras or {}).get("api_key")
    return None


def _secret_extras(secret: ResolvedSecret) -> dict:
    data = secret.secret.data
    if secret.secret.kind == SecretKind.CUSTOM_PROVIDER:
        return data.provider.extras or {}
    return {}


async def _direct_auth(
    route: LLMResolvedRoute, secret: Optional[ResolvedSecret]
) -> Dict[str, str]:
    if secret is None:
        return {}
    key = _secret_key(secret)
    if not key:
        return {}
    header, prefix = _DIRECT_AUTH_HEADERS.get(route.provider_key, _DEFAULT_AUTH_HEADER)
    return {header: f"{prefix}{key}"}


async def _custom_auth(
    route: LLMResolvedRoute, secret: Optional[ResolvedSecret]
) -> Dict[str, str]:
    """A custom endpoint authenticates with its stored key and nothing else.

    `extras` used to be copied out as headers, one per entry, whatever the entry was named.
    That put two definitions of "credential" in the codebase and let them disagree: the
    gateway sent `extras["X-Api-Key"]` as authentication while the vault's public projection,
    which strips a declared vocabulary of SDK configuration keys, returned that same value in
    plaintext from a write-only record. The sibling module states the settled meaning —
    "a custom endpoint's `extras` are configuration, not secrets"
    (`core/gateways/dtos.py::_INJECTED_CREDENTIAL_HEADERS`) — and the echo scanner already
    relies on it, never scanning a relayed response for an extras value.

    So extras stop being headers rather than the projection stopping at extras. An allowlist
    of permitted extras-as-headers would reopen the moment someone added a key to it without
    classifying it on the redaction side, which is exactly how this arrived; with no mapping
    at all there is nothing to add to. Every remaining extras key the platform reads as
    credential material (`aws_bearer_token_bedrock`, `vertex_ai_credentials`) is named by a
    strategy below and classified in the shared vocabulary
    (`agenta.sdk.agents.connections.credentials`), whose parity test fails the build on an
    unclassified key.

    The cost: an endpoint that authenticated by smuggling a header through `extras` now gets
    a 401. That header belongs in the endpoint's own registered `headers`, which travel by
    design — and which are endpoint configuration, readable by anyone who can read the
    endpoint, so a secret put there is not write-only and is not pretending to be.
    """
    if secret is None:
        return {}
    key = _secret_key(secret)
    return {"Authorization": f"Bearer {key}"} if key else {}


async def _azure_auth(
    route: LLMResolvedRoute, secret: Optional[ResolvedSecret]
) -> Dict[str, str]:
    key = secret and _secret_key(secret)
    if not key:
        raise LLMUpstreamError(
            provider_key=route.provider_key,
            status_code=None,
            detail="azure endpoint has no secret",
        )
    return {"api-key": key}


def bedrock_api_key(secret: Optional[ResolvedSecret]) -> Optional[str]:
    """The Bedrock API key a connection holds, the one credential the gateway sends to
    Bedrock (as a bearer token)."""
    if secret is None:
        return None
    return _secret_extras(secret).get("aws_bearer_token_bedrock") or _secret_key(secret)


async def _bedrock_auth(
    route: LLMResolvedRoute, secret: Optional[ResolvedSecret]
) -> Dict[str, str]:
    token = bedrock_api_key(secret)
    if not token:
        # A connection saved with an AWS access key pair has no Bedrock API key, and the
        # gateway cannot sign with the pair. Said as a secret the caller can fix, not as an
        # upstream failure: that one reaches the person as "upstream request failed".
        extras = _secret_extras(secret) if secret else {}
        holds_access_key = bool(extras.get("aws_access_key_id"))
        raise SecretInvalidError(
            target="this Bedrock connection",
            detail=(
                "it holds an AWS access key, and the gateway calls Bedrock only with a "
                "Bedrock API key. Add a Bedrock API key to the connection"
                if holds_access_key
                else "it has no Bedrock API key. Add one to the connection"
            ),
        )
    return {"Authorization": f"Bearer {token}"}


def _document_urls(value: Any, found: List[str]) -> List[str]:
    """Every URL-shaped string anywhere in a credential document, in document order."""
    if isinstance(value, str):
        if "://" in value and value not in found:
            found.append(value)
    elif isinstance(value, dict):
        for nested in value.values():
            _document_urls(nested, found)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _document_urls(item, found)
    return found


async def _guarded_credential_document(
    route: LLMResolvedRoute, credentials: Any
) -> Dict[str, Any]:
    """The service-account document, checked against the egress boundary before it is used.

    The document is tenant data. `_VertexTokenMinter` posts to its `token_uri` over the
    pinned egress client, but every URL-shaped value in the document is checked here first,
    not `token_uri` alone, so a document that names any refused URL fails before signing or
    dialing. The check walks the document instead of listing field names, and refuses any
    URL the boundary refuses, including a non-http scheme, which `open_egress` rejects for
    us. The checks run concurrently so a document with four URLs costs one resolution's
    latency.
    """
    if isinstance(credentials, dict):
        document = credentials
    elif isinstance(credentials, str):
        try:
            document = json.loads(credentials)
        except (TypeError, ValueError) as exc:
            # A stored credential is the service-account JSON; a path is the server's
            # filesystem addressed by tenant data, so it never gets that far.
            raise LLMUpstreamError(
                provider_key=route.provider_key,
                status_code=None,
                detail="vertex credential must be the service-account JSON document",
            ) from exc
    else:
        raise LLMUpstreamError(
            provider_key=route.provider_key,
            status_code=None,
            detail="vertex credential must be the service-account JSON document",
        )

    # Other credential types (external accounts, credential sources) make the token flow
    # read files, call URLs or run programs on the server's behalf.
    if (
        not isinstance(document, dict)
        or document.get("type") != "service_account"
        or "credential_source" in document
    ):
        raise LLMUpstreamError(
            provider_key=route.provider_key,
            status_code=None,
            detail="vertex credential must be the service-account JSON document",
        )

    urls = _document_urls(document, [])
    if urls:
        results = await asyncio.gather(
            *(open_egress(url) for url in urls), return_exceptions=True
        )
        for result in results:
            if isinstance(result, EgressRefusedError):
                raise LLMUpstreamError(
                    provider_key=route.provider_key,
                    status_code=None,
                    detail=f"vertex credential URL refused: {result.relay_detail}",
                )
            if isinstance(result, BaseException):
                raise result

    return document


_VERTEX_SCOPE = "https://www.googleapis.com/auth/cloud-platform"
_VERTEX_TOKEN_AUDIENCE = "https://oauth2.googleapis.com/token"
_VERTEX_JWT_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
_VERTEX_JWT_LIFETIME_SECONDS = 3600
_VERTEX_DEFAULT_TOKEN_LIFETIME_SECONDS = 3600
_VERTEX_REFRESH_MARGIN_SECONDS = 225  # 3m45s, matching google-auth's refresh threshold
_VERTEX_EXPIRY_SKEW_SECONDS = 10
_VERTEX_TOKEN_TIMEOUT_SECONDS = 30.0
_VERTEX_TOKEN_RESPONSE_MAX_BYTES = 64 * 1024
_VERTEX_TOKEN_CACHE_MAX_SIZE = 256
# google-auth retries the token request up to three times on these answers.
_VERTEX_TOKEN_ATTEMPTS = 3
_VERTEX_TOKEN_RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
_VERTEX_TOKEN_RETRY_DELAY_SECONDS = 0.5
# After a failed refresh, callers use the still-valid token this long before trying again.
_VERTEX_FAILED_REFRESH_PAUSE_SECONDS = 30.0


class _VertexTokenMinter:
    """Mint and cache Vertex OAuth2 access tokens over the gateway's pinned egress client.

    Signs the RFC 7523 JWT bearer assertion locally using google-auth's RSA signer and
    performs the HTTP token exchange directly through `open_egress` + `egress_client()`
    (pinned literal IP, TLS SNI, no cookies, no redirects). No third-party HTTP stack ever
    resolves or follows `token_uri`.
    """

    def __init__(self, *, transport: Optional[httpx.AsyncBaseTransport] = None) -> None:
        self._transport = transport
        # Keys are a digest of the credential document and project, so the private key
        # is not kept in these maps. Values are (token, refresh_at, expires_at).
        self._tokens: Dict[Tuple[str, str], Tuple[str, float, float]] = {}
        # One lock per key while a mint for that key runs or waits; the entry is removed
        # when its last user leaves, so failed or rotated credentials leave nothing behind.
        self._locks: Dict[Tuple[str, str], Tuple[asyncio.Lock, int]] = {}

    @asynccontextmanager
    async def _locked(self, cache_key: Tuple[str, str]) -> AsyncIterator[None]:
        lock, users = self._locks.get(cache_key, (None, 0))
        if lock is None:
            lock = asyncio.Lock()
        self._locks[cache_key] = (lock, users + 1)
        try:
            async with lock:
                yield
        finally:
            _, users = self._locks[cache_key]
            if users <= 1:
                del self._locks[cache_key]
            else:
                self._locks[cache_key] = (lock, users - 1)

    def _fresh_token(self, cache_key: Tuple[str, str]) -> Optional[str]:
        """A cached token that is not yet due for refresh."""
        entry = self._tokens.get(cache_key)
        if entry is not None and time.monotonic() < entry[1]:
            return entry[0]
        return None

    def _unexpired_token(self, cache_key: Tuple[str, str]) -> Optional[str]:
        """A cached token that is due for refresh but still valid, used when refresh fails."""
        entry = self._tokens.get(cache_key)
        if entry is not None and time.monotonic() < entry[2]:
            return entry[0]
        return None

    def _store_token(
        self,
        cache_key: Tuple[str, str],
        token: str,
        expires_in: float,
        requested_at: float,
    ) -> None:
        # The lifetime counts from when the request was sent, not from when the answer
        # arrived, so a slow answer does not stretch the cached expiry.
        now = requested_at
        expires_at = now + expires_in - _VERTEX_EXPIRY_SKEW_SECONDS
        # A short-lived token is refreshed halfway through its life, so callers that
        # waited for this mint can still use it.
        refresh_at = (
            now + expires_in - min(_VERTEX_REFRESH_MARGIN_SECONDS, expires_in / 2)
        )
        if len(self._tokens) >= _VERTEX_TOKEN_CACHE_MAX_SIZE:
            current = time.monotonic()
            for key in [k for k, entry in self._tokens.items() if current >= entry[2]]:
                self._tokens.pop(key, None)
            while len(self._tokens) >= _VERTEX_TOKEN_CACHE_MAX_SIZE:
                self._tokens.pop(next(iter(self._tokens)), None)
        self._tokens[cache_key] = (token, refresh_at, expires_at)

    @staticmethod
    def _sign_assertion(
        document: Dict[str, Any], *, provider_key: Optional[str]
    ) -> Tuple[str, str]:
        from google.auth import crypt, jwt
        from google.auth.exceptions import MalformedError

        client_email = document.get("client_email")
        token_uri = document.get("token_uri")
        if not isinstance(client_email, str) or not client_email:
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail="vertex service-account credential is missing client_email",
            )
        if not isinstance(token_uri, str) or not token_uri:
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail="vertex service-account credential is missing token_uri",
            )
        try:
            signer = crypt.RSASigner.from_service_account_info(document)
        except (MalformedError, KeyError, TypeError, ValueError) as exc:
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail="vertex service-account credential has an invalid private_key",
            ) from exc

        now = int(time.time())
        payload = {
            "iat": now,
            "exp": now + _VERTEX_JWT_LIFETIME_SECONDS,
            "iss": client_email,
            # google-auth signs this audience whatever `token_uri` the document names.
            "aud": _VERTEX_TOKEN_AUDIENCE,
            "scope": _VERTEX_SCOPE,
        }
        assertion = jwt.encode(signer, payload)
        return token_uri, (
            assertion.decode("ascii") if isinstance(assertion, bytes) else assertion
        )

    async def _post_assertion(
        self, target: EgressTarget, assertion: str, *, provider_key: Optional[str]
    ) -> bytes:
        """One POST of the assertion to the checked address; returns the raw 200 body."""
        headers = httpx.Headers(target.headers)
        headers["Accept"] = "application/json"
        # The size limit below counts raw bytes, so the body must not be compressed.
        headers["Accept-Encoding"] = "identity"
        async with egress_client(
            timeout=_VERTEX_TOKEN_TIMEOUT_SECONDS, transport=self._transport
        ) as client:
            async with client.stream(
                "POST",
                target.url,
                data={"grant_type": _VERTEX_JWT_GRANT_TYPE, "assertion": assertion},
                headers=headers,
                extensions=target.extensions,
            ) as response:
                if 300 <= response.status_code < 400:
                    raise LLMUpstreamError(
                        provider_key=provider_key,
                        status_code=None,
                        detail="vertex token exchange refused: token_uri returned a redirect",
                    )
                if response.status_code != 200:
                    raise LLMUpstreamError(
                        provider_key=provider_key,
                        status_code=response.status_code,
                        detail=(
                            "vertex token exchange failed with status "
                            f"{response.status_code}"
                        ),
                    )
                encoding = response.headers.get("content-encoding", "identity")
                if encoding.strip().lower() not in ("", "identity"):
                    raise LLMUpstreamError(
                        provider_key=provider_key,
                        status_code=None,
                        detail="vertex token endpoint returned a compressed response",
                    )
                chunks: List[bytes] = []
                total = 0
                async for chunk in response.aiter_raw():
                    total += len(chunk)
                    if total > _VERTEX_TOKEN_RESPONSE_MAX_BYTES:
                        raise LLMUpstreamError(
                            provider_key=provider_key,
                            status_code=None,
                            detail="vertex token endpoint response exceeded size limit",
                        )
                    chunks.append(chunk)
                return b"".join(chunks)

    async def _exchange(
        self, token_uri: str, assertion: str, *, provider_key: Optional[str]
    ) -> Tuple[str, float, float]:
        """Trade the assertion for (access_token, expires_in, requested_at), retrying brief
        failures. `requested_at` is the monotonic time the successful attempt started."""
        try:
            target = await open_egress(token_uri)
        except EgressRefusedError as exc:
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail=f"vertex credential URL refused: {exc.relay_detail}",
            ) from exc

        for attempt in range(1, _VERTEX_TOKEN_ATTEMPTS + 1):
            last = attempt == _VERTEX_TOKEN_ATTEMPTS
            requested_at = time.monotonic()
            try:
                raw_body = await self._post_assertion(
                    target, assertion, provider_key=provider_key
                )
                break
            except LLMUpstreamError as exc:
                if last or exc.status_code not in _VERTEX_TOKEN_RETRY_STATUSES:
                    raise
            except httpx.RequestError as exc:
                if last:
                    failure = classify_transport_error(exc)
                    raise LLMUpstreamError(
                        provider_key=provider_key,
                        status_code=None,
                        detail=f"vertex token exchange failed: {failure.detail}",
                    ) from exc
            await asyncio.sleep(_VERTEX_TOKEN_RETRY_DELAY_SECONDS * attempt)

        try:
            body = json.loads(raw_body)
        except (TypeError, ValueError) as exc:
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail="vertex token endpoint returned invalid JSON",
            ) from exc

        access_token = body.get("access_token") if isinstance(body, dict) else None
        if not isinstance(access_token, str) or not access_token:
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail="vertex token endpoint response did not include an access_token",
            )

        raw_expires = body.get("expires_in")
        if raw_expires is None:
            return (
                access_token,
                float(_VERTEX_DEFAULT_TOKEN_LIFETIME_SECONDS),
                requested_at,
            )
        try:
            expires_in = float(raw_expires)
        except (TypeError, ValueError, OverflowError):
            expires_in = float("nan")
        if isinstance(raw_expires, bool) or not (
            math.isfinite(expires_in) and expires_in > 0
        ):
            raise LLMUpstreamError(
                provider_key=provider_key,
                status_code=None,
                detail="vertex token endpoint returned an invalid expires_in",
            )
        return access_token, expires_in, requested_at

    async def get_access_token_async(
        self,
        *,
        credentials: Dict[str, Any],
        project_id: str,
        provider_key: Optional[str] = None,
    ) -> Tuple[str, str]:
        digest = hashlib.sha256(
            json.dumps(credentials, sort_keys=True).encode("utf-8")
        ).hexdigest()
        cache_key = (digest, project_id)
        cached = self._fresh_token(cache_key)
        if cached is not None:
            return cached, project_id

        async with self._locked(cache_key):
            cached = self._fresh_token(cache_key)
            if cached is not None:
                return cached, project_id

            token_uri, assertion = self._sign_assertion(
                credentials, provider_key=provider_key
            )
            try:
                access_token, expires_in, requested_at = await self._exchange(
                    token_uri, assertion, provider_key=provider_key
                )
            except LLMUpstreamError:
                # A failed refresh does not fail the call while the old token is valid. The
                # next refresh waits a short time, so callers queued on this lock use the
                # old token instead of each repeating the failed exchange.
                still_valid = self._unexpired_token(cache_key)
                if still_valid is not None:
                    _, _, expires_at = self._tokens[cache_key]
                    pause_until = min(
                        time.monotonic() + _VERTEX_FAILED_REFRESH_PAUSE_SECONDS,
                        expires_at,
                    )
                    self._tokens[cache_key] = (still_valid, pause_until, expires_at)
                    return still_valid, project_id
                raise

            self._store_token(cache_key, access_token, expires_in, requested_at)
            return access_token, project_id


# One token minter for the process, caching minted tokens keyed by credential document
# and project so consecutive requests do not pay an OAuth round trip on every call.
_vertex_minter: Optional[_VertexTokenMinter] = None


def _vertex_token_minter() -> _VertexTokenMinter:
    global _vertex_minter
    if _vertex_minter is None:
        _vertex_minter = _VertexTokenMinter()
    return _vertex_minter


async def _vertex_auth(
    route: LLMResolvedRoute, secret: Optional[ResolvedSecret]
) -> Dict[str, str]:
    extras = _secret_extras(secret) if secret else {}
    credentials = extras.get("vertex_ai_credentials") or extras.get(
        "vertex_credentials"
    )
    project = (route.extras or {}).get("vertex_project")
    if not credentials or not project:
        raise LLMUpstreamError(
            provider_key=route.provider_key,
            status_code=None,
            detail="vertex endpoint needs a service-account credential and extras.vertex_project",
        )
    # The opt-in mock credential exercises the Vertex route without Google token minting.
    if env.mock_gateways.enabled and credentials == "agenta-gateway-mock":
        return {"Authorization": f"Bearer {env.mock_gateways.upstream_token}"}
    document = await _guarded_credential_document(route, credentials)
    token, _project = await _vertex_token_minter().get_access_token_async(
        credentials=document,
        project_id=project,
        provider_key=route.provider_key,
    )
    return {"Authorization": f"Bearer {token}"}


async def _sagemaker_auth(
    route: LLMResolvedRoute, secret: Optional[ResolvedSecret]
) -> Dict[str, str]:  # noqa: ARG001
    raise LLMUpstreamError(
        provider_key=route.provider_key,
        status_code=None,
        detail="sagemaker has no fixed request protocol and is not reachable through the gateway",
    )


_AUTH: Dict[
    LLMDeploymentKind,
    Callable[
        [LLMResolvedRoute, Optional[ResolvedSecret]],
        Coroutine[None, None, Dict[str, str]],
    ],
] = {
    LLMDeploymentKind.DIRECT: _direct_auth,
    LLMDeploymentKind.CUSTOM: _custom_auth,
    LLMDeploymentKind.AZURE: _azure_auth,
    LLMDeploymentKind.BEDROCK: _bedrock_auth,
    LLMDeploymentKind.VERTEX: _vertex_auth,
    LLMDeploymentKind.SAGEMAKER: _sagemaker_auth,
}


async def build_auth_headers(
    route: LLMResolvedRoute,
    secret: Optional[ResolvedSecret],
    *,
    protocol: LLMProtocol = LLMProtocol.CHAT_COMPLETIONS,
) -> Dict[str, str]:
    if (
        protocol == LLMProtocol.GEMINI
        and route.deployment_kind == LLMDeploymentKind.DIRECT
    ):
        # AI Studio's native API refuses a bearer key; its OpenAI-compatible one takes it.
        key = secret and _secret_key(secret)
        return {"x-goog-api-key": key} if key else {}
    strategy = _AUTH.get(route.deployment_kind)
    if strategy is None:
        raise LLMUpstreamError(
            provider_key=route.provider_key,
            status_code=None,
            detail=f"no auth strategy for deployment_kind {route.deployment_kind!r}",
        )
    return await strategy(route, secret)
