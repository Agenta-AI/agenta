"""Shared offline workflow runtime helpers for SDK unit tests."""

from __future__ import annotations

from contextlib import contextmanager
from unittest.mock import MagicMock, patch
from uuid import uuid4

from agenta.sdk.middlewares.running import vault as vault_module


def unique_handler(fn):
    fn.__name__ = f"{fn.__name__}_{uuid4().hex[:8]}"
    return fn


@contextmanager
def offline_workflow_runtime(monkeypatch):
    async def _no_secrets(*_args, **_kwargs):
        return [], [], []

    monkeypatch.setattr(vault_module, "get_secrets", _no_secrets)
    with (
        patch("agenta.sdk.decorators.tracing.ag") as mock_ag,
        patch("agenta.sdk.decorators.running.ag") as mock_run_ag,
    ):
        span = MagicMock()
        span.is_recording.return_value = False
        span.get_span_context.return_value = MagicMock(trace_id=0, span_id=0)
        mock_ag.tracing = MagicMock()
        mock_ag.tracing.get_current_span.return_value = span
        mock_ag.tracing.redact = None
        tracer = MagicMock()
        tracer.start_as_current_span.return_value.__enter__ = MagicMock(
            return_value=span
        )
        tracer.start_as_current_span.return_value.__exit__ = MagicMock(
            return_value=None
        )
        mock_ag.tracer = tracer
        mock_run_ag.DEFAULT_AGENTA_SINGLETON_INSTANCE = MagicMock()
        mock_run_ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.api_key = None
        yield
