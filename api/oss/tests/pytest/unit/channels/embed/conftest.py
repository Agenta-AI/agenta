"""Shared fixtures for the embed route tests."""

import pytest


@pytest.fixture
def record_states():
    """Wraps an app to keep each request's state after the response, as the access log
    reads it. Returns (wrapped app, list of states)."""

    return _recording_states


def _recording_states(app):
    """The app, wrapped to keep each request's state after the response, as the access
    log reads it."""

    states = []

    async def wrapper(scope, receive, send):
        await app(scope, receive, send)
        if scope["type"] == "http":
            states.append(dict(scope.get("state") or {}))

    return wrapper, states
