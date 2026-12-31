"""A streaming `litellm.completion` call must still produce a finished span.

litellm reports the end of a sync stream through `log_success_event`, with
`kwargs["stream"]` set and the assembled response as `response_obj`.
"""

import time

import litellm
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter,
)

import agenta as ag
from agenta.sdk.litellm.litellm import litellm_handler


def test_sync_stream_ends_the_span(monkeypatch):
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    monkeypatch.setattr(ag, "tracer", provider.get_tracer(__name__), raising=False)

    handler = litellm_handler()
    # litellm copies `callbacks` into these lists on first use.
    for name in (
        "input_callback",
        "success_callback",
        "failure_callback",
        "_async_success_callback",
        "_async_failure_callback",
    ):
        monkeypatch.setattr(litellm, name, [])
    monkeypatch.setattr(litellm, "callbacks", [handler])

    list(
        litellm.completion(
            model="gpt-4o-mini",
            messages=[{"role": "user", "content": "hi"}],
            mock_response="hello there",
            stream=True,
        )
    )

    # litellm runs the sync success callbacks on a worker thread.
    deadline = time.monotonic() + 10
    while not exporter.get_finished_spans() and time.monotonic() < deadline:
        time.sleep(0.05)

    (span,) = exporter.get_finished_spans()
    assert span.attributes["ag.data.outputs.completion.0.content"] == "hello there"
    assert span.attributes["ag.metrics.unit.tokens.total"] > 0
    assert handler.span == {}
