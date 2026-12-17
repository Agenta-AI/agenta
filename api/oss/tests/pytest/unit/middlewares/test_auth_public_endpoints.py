import pytest
from fastapi import HTTPException
from starlette.requests import Request

from oss.src.middlewares.auth import _check_authentication_token, auth_middleware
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
            "/api/channels/embed/../../mounts/files/export",
            b"/api/channels/embed%2F..%2F..%2Fmounts%2Ffiles%2Fexport",
        ),
        (
            "/api/channels/embed/../../mounts/files/export",
            b"/api/channels/embed/../../mounts/files/export",
        ),
        ("/api/channels/embed/./x", b"/api/channels/embed/./x"),
        (
            "/api/channels/embed/x?/../../mounts",
            b"/api/channels/embed/x%3F/../../mounts",
        ),
        ("/api/mounts/files/../export", b"/api/mounts/files/../export"),
        ("/api/channels/embed/a/b", b"/api/channels/embed/a%2fb"),
        ("/api/channels/embed/a\\b", b"/api/channels/embed/a%5Cb"),
    ],
)
async def test_ambiguous_path_is_refused_before_public_prefix(path, raw_path):
    with pytest.raises(HTTPException) as exc:
        await _check_authentication_token(_raw_request(path, raw_path))
    assert exc.value.status_code == 400
    assert exc.value.detail == "This address is not valid."


@pytest.mark.asyncio
async def test_traversal_form_answers_400_through_middleware():
    request = _raw_request(
        "/api/channels/embed/../../mounts/files/export",
        b"/api/channels/embed%2F..%2F..%2Fmounts%2Ffiles%2Fexport",
    )

    async def call_next(_request):
        raise AssertionError("the route must not run")

    response = await auth_middleware(request, call_next)
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path", ["/api/mounts/files/export", "/api/mounts/files/export/"]
)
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
