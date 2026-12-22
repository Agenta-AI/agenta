from unittest.mock import patch
from urllib.parse import quote, unquote

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from oss.src.middlewares.auth import _check_authentication_token, auth_middleware
from oss.src.middlewares.prefix import ApiPrefixStripMiddleware
from oss.src.utils.exceptions import UnauthorizedException


def _request(path: str) -> Request:
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": path,
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", ["", "/api"])
async def test_session_named_control_still_requires_project_auth(prefix):
    with pytest.raises(UnauthorizedException):
        await _check_authentication_token(_request(f"{prefix}/sessions/control/cancel"))


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", ["", "/api"])
async def test_runner_command_outcome_route_remains_auth_exempt(prefix):
    await _check_authentication_token(
        _request(f"{prefix}/sessions/control/commands/command-id/outcome")
    )


def _raw_request(path: str, raw_path: bytes) -> Request:
    request = _request(path)
    request.scope["raw_path"] = raw_path
    return request


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path,raw_path",
    [
        (
            "/api/channels/embed/../../x/y",
            b"/api/channels/embed%2F..%2F..%2Fx%2Fy",
        ),
        (
            "/api/channels/embed/../../x/y",
            b"/api/channels/embed/../../x/y",
        ),
        ("/api/channels/embed/./x", b"/api/channels/embed/./x"),
        (
            "/api/channels/embed/x?/../../x/y",
            b"/api/channels/embed/x%3F/../../x/y",
        ),
        ("/api/x/z/../y", b"/api/x/z/../y"),
    ],
)
async def test_dot_segment_path_answers_400(path, raw_path):
    await _assert_invalid_path(_raw_request(path, raw_path))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path,raw_path",
    [
        ("/api/channels/embed/a/b", b"/api/channels/embed/a%2fb"),
        ("/api/channels/embed/a\\b", b"/api/channels/embed/a%5Cb"),
        ("/api/channels/embed/a%2Fz", b"/api/channels/embed/a%252Fz"),
        ("/api/channels/embed/a%5cz", b"/api/channels/embed/a%255cz"),
        ("/api/channels/embed/%2e", b"/api/channels/embed/%252e"),
        ("/api/channels/embed/a/b", rb"/api/channels/embed/a\b"),
    ],
)
async def test_ambiguous_raw_path_answers_400(path, raw_path):
    await _assert_invalid_path(_raw_request(path, raw_path))


@pytest.mark.asyncio
async def test_backslash_without_raw_path_answers_400():
    await _assert_invalid_path(_request(r"/api/channels/embed/a\b"))


async def _assert_invalid_path(request):
    with pytest.raises(HTTPException) as exc:
        await _check_authentication_token(request)
    assert exc.value.status_code == 400
    assert exc.value.detail == "This address is not valid."


@pytest.mark.asyncio
async def test_encoded_separator_answers_400():
    request = _raw_request(
        "/api/channels/embed/../../x/y",
        b"/api/channels/embed%2F..%2F..%2Fx%2Fy",
    )

    async def call_next(_request):
        raise AssertionError("the route must not run")

    response = await auth_middleware(request, call_next)
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/x/y", "/api/x/y/"])
async def test_private_route_without_credentials_is_401(path):
    with pytest.raises(UnauthorizedException):
        await _check_authentication_token(_raw_request(path, path.encode()))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/api/channels/embed/widget-id/config",
        "/api/channels/embed/widget-id/config/",
        "/api/channels/embed/widget-id/client-metadata.json",
        "/api/channels/embed/widget-id/file..json",
        "/api/.well-known/jwks.json",
    ],
)
async def test_public_paths_with_dots_inside_segments_pass(path):
    await _check_authentication_token(_raw_request(path, path.encode()))


def _encode_character(character: str, depth: int) -> str:
    encoded = f"%{ord(character):02x}"
    for _ in range(1, depth):
        encoded = quote(encoded)
    return encoded


def _ambiguous_path_cases(*, with_raw_path: bool):
    for character in ("/", "\\", "."):
        for depth in range(1, 5):
            encoded = _encode_character(character, depth)
            if character == ".":
                yield encoded
                yield f".{encoded}/admin"
            else:
                yield f"a{encoded}z"
        if with_raw_path:
            escaped = "".join(
                _encode_character(c, 1) for c in _encode_character(character, 1)
            )
            if character == ".":
                yield f"{escaped * 2}/admin"
            else:
                yield f"a{escaped}z"

    yield f"a{_encode_character('/', 1).upper()}z"
    if with_raw_path:
        separator = _encode_character("/", 2)
        yield f"a{separator[:-1]}{_encode_character(separator[-1], 1)}z"


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", ["", "/api"])
@pytest.mark.parametrize("suffix", _ambiguous_path_cases(with_raw_path=True))
async def test_ambiguous_request_paths_are_refused(prefix, suffix):
    raw = f"{prefix}/channels/embed/{suffix}"
    request = _raw_request(unquote(raw), raw.encode())
    scope = ApiPrefixStripMiddleware(None)._normalize(request.scope)
    await _assert_invalid_path(Request(scope))


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix", _ambiguous_path_cases(with_raw_path=False))
@pytest.mark.parametrize("raw", [None, b"", "absent"])
async def test_ambiguous_paths_without_raw_bytes_are_refused(suffix, raw):
    request = _request(f"/api/channels/embed/{suffix}")
    if raw != "absent":
        request.scope["raw_path"] = raw
    await _assert_invalid_path(request)


@pytest.mark.asyncio
@pytest.mark.parametrize("depth", range(1, 5))
@pytest.mark.parametrize("character", ["A", "."])
async def test_ordinary_encoded_paths_pass(character, depth):
    encoded = _encode_character(character, depth)
    path = f"/api/channels/embed/a{encoded}z"
    await _check_authentication_token(_request(path))
    request = _raw_request(unquote(path), path.encode())
    scope = ApiPrefixStripMiddleware(None)._normalize(request.scope)
    await _check_authentication_token(Request(scope))


@pytest.mark.asyncio
async def test_path_still_changing_at_decode_limit_is_refused():
    encoded = _encode_character("A", 8)
    await _assert_invalid_path(_request(f"/api/channels/embed/a{encoded}z"))


@pytest.mark.asyncio
@pytest.mark.parametrize("marker", ["%3F", "%23"])
async def test_refusal_logs_full_scope_path(marker):
    raw = f"/api/channels/embed/x{marker}/../../x/y"
    with patch("oss.src.middlewares.auth.log.warning") as warning:
        await _assert_invalid_path(_raw_request(unquote(raw), raw.encode()))
    assert warning.call_args.kwargs["path"] == unquote(raw)
