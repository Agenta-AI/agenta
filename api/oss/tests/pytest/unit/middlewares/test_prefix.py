import pytest
from starlette.routing import Route

from oss.src.middlewares.prefix import (
    ORIGINAL_RAW_PATH_SCOPE_KEY,
    ApiPrefixStripMiddleware,
)


def _scope(path: str, raw_path: bytes | None = None) -> dict:
    scope = {"type": "http", "method": "GET", "path": path}
    if raw_path is not None:
        scope["raw_path"] = raw_path
    return scope


async def _run(scope: dict, routes=None) -> dict:
    captured: dict = {}

    async def app(inner_scope, receive, send):
        captured["scope"] = inner_scope

    async def receive():
        return {}

    async def send(message):
        pass

    await ApiPrefixStripMiddleware(app, routes=routes)(scope, receive, send)
    return captured["scope"]


@pytest.mark.asyncio
async def test_strips_single_api_prefix():
    scope = await _run(_scope("/api/sessions/streams/", b"/api/sessions/streams/"))
    assert scope["path"] == "/sessions/streams/"
    assert scope["raw_path"] == b"/sessions/streams/"


@pytest.mark.asyncio
async def test_strips_double_api_prefix():
    # The bug this middleware exists to guard against: a caller that double-prefixes must
    # still route rather than 404 on a single strip pass.
    scope = await _run(
        _scope("/api/api/sessions/streams/", b"/api/api/sessions/streams/")
    )
    assert scope["path"] == "/sessions/streams/"
    assert scope["raw_path"] == b"/sessions/streams/"


@pytest.mark.asyncio
async def test_bare_api_root_strips_to_slash():
    scope = await _run(_scope("/api"))
    assert scope["path"] == "/"


@pytest.mark.asyncio
async def test_no_prefix_left_untouched():
    scope = await _run(_scope("/sessions/streams/", b"/sessions/streams/"))
    assert scope["path"] == "/sessions/streams/"
    assert scope["raw_path"] == b"/sessions/streams/"


@pytest.mark.asyncio
async def test_path_that_merely_starts_with_api_word_is_untouched():
    # `/apiary` must not be mistaken for a prefixed `/api` path.
    scope = await _run(_scope("/apiary/thing"))
    assert scope["path"] == "/apiary/thing"


@pytest.mark.asyncio
async def test_percent_encoded_prefix_keeps_raw_path_in_sync():
    # The ASGI server decodes `path` (so `/%61pi/...` already reads as `/api/...`), but
    # `raw_path` keeps the literal percent-encoded bytes, which never match a literal `b"/api"`
    # prefix check. `raw_path` must not go stale relative to the now-stripped `path`.
    scope = await _run(_scope("/api/sessions/streams/", b"/%61pi/sessions/streams/"))
    assert scope["path"] == "/sessions/streams/"
    assert scope["raw_path"] == b"/sessions/streams/"


@pytest.mark.asyncio
async def test_alternate_slash_form_preserves_non_ascii_raw_path():
    # The route table only knows the slashed form here, so the middleware resolves to it; the
    # non-ASCII byte must survive that (a plain ascii-encode("ignore") would silently drop it).
    def routes():
        return [Route("/café/", lambda r: None, methods=["GET"])]

    scope = await _run(_scope("/café", "/café".encode("utf-8")), routes=routes)
    assert scope["path"] == "/café/"
    assert scope["raw_path"] == "/café/".encode("utf-8")


@pytest.mark.asyncio
async def test_preserves_original_raw_path_when_stripping_api_prefix():
    raw = b"/api/services/invoke/agent%2Fv0/invoke"
    scope = await _run(_scope("/api/services/invoke/agent/v0/invoke", raw))
    assert scope["path"] == "/services/invoke/agent/v0/invoke"
    # An encoded slash stays in raw_path, so that auth can refuse the path.
    assert scope["raw_path"] == raw
    assert scope[ORIGINAL_RAW_PATH_SCOPE_KEY] == raw


@pytest.mark.asyncio
async def test_preserves_first_original_raw_path_without_overwriting():
    first_raw = b"/api/api/services/invoke/agent%2Fv0/invoke"
    scope = _scope(
        "/api/services/invoke/agent/v0/invoke",
        b"/api/services/invoke/agent/v0/invoke",
    )
    scope[ORIGINAL_RAW_PATH_SCOPE_KEY] = first_raw
    result = await _run(scope)
    assert result["path"] == "/services/invoke/agent/v0/invoke"
    assert result[ORIGINAL_RAW_PATH_SCOPE_KEY] == first_raw
