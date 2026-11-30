"""`SimpleTracesService.query_session_feedback`: the caller's own chat feedback on one
session, read from every page of the span query."""

from unittest.mock import AsyncMock
from uuid import uuid4

from oss.src.core.tracing.dtos import (
    Condition,
    Focus,
    ListOperator,
    OTelSpan,
    Trace,
    Windowing,
)
from oss.src.core.tracing.service import SimpleTracesService

_SESSION = "4f0c2a1e-7b7d-4c55-9d0e-2b8f3f1a9c10"


def _feedback_trace(*, turn_id: str, evaluator_slug: str = "chat-feedback") -> Trace:
    trace_id = uuid4().hex
    span = OTelSpan(
        trace_id=trace_id,
        span_id=uuid4().hex[16:],
        span_name=evaluator_slug,
        session_id=_SESSION,
        turn_id=turn_id,
        attributes={
            "ag": {
                "flags": {"is_feedback": True, "is_web": True},
                "data": {"outputs": {"rating": "bad", "comment": ""}},
                "references": {
                    "evaluator": {"id": str(uuid4()), "slug": evaluator_slug}
                },
                "session": {"id": _SESSION},
                "turn": {"id": turn_id},
                "annotation": {"scope": "turn"},
            }
        },
    )
    return Trace(trace_id=trace_id, spans={span.span_name: span})


def _conditions(query) -> dict:
    return {
        (condition.field, condition.key): condition
        for condition in query.filtering.conditions
        if isinstance(condition, Condition)
    }


async def test_reads_every_page_and_keeps_only_chat_feedback():
    first, second, other = (
        _feedback_trace(turn_id="turn-1"),
        _feedback_trace(turn_id="turn-2"),
        # The span query matches the slug on any reference; the service keeps only
        # the evaluator's.
        _feedback_trace(turn_id="turn-1", evaluator_slug="quality-rating"),
    )
    next_page = Windowing(limit=100, next=uuid4())
    tracing_service = AsyncMock()
    tracing_service.query_traces_page.side_effect = [
        ([first, other], next_page),
        ([second], None),
    ]
    service = SimpleTracesService(
        tracing_service=tracing_service,
        annotation_general_fields_service=AsyncMock(),
    )
    user_id = uuid4()

    feedback = await service.query_session_feedback(
        project_id=uuid4(), user_id=user_id, session_id=_SESSION
    )

    assert [item.turn_id for item in feedback] == ["turn-1", "turn-2"]
    for item, trace in zip(feedback, (first, second)):
        span = next(iter(trace.spans.values()))
        assert item.trace_id == span.trace_id
        assert item.span_id == span.span_id
        assert item.origin.value == "human" and item.channel.value == "web"
        assert item.data == {"outputs": {"rating": "bad", "comment": ""}}
        assert item.references.evaluator.slug == "chat-feedback"

    calls = tracing_service.query_traces_page.await_args_list
    assert len(calls) == 2
    assert calls[1].kwargs["query"].windowing == next_page

    query = calls[0].kwargs["query"]
    assert query.formatting.focus == Focus.TRACE
    assert query.windowing.limit
    conditions = _conditions(query)
    assert conditions[("session_id", None)].value == _SESSION
    assert conditions[("attributes", "ag.annotation.scope")].value == "turn"
    assert conditions[("attributes", "ag.annotation.author.user_id")].value == str(
        user_id
    )
    references = conditions[("references", None)]
    assert references.operator == ListOperator.IN
    assert references.value == [{"slug": "chat-feedback"}]


async def test_no_feedback_reads_one_page():
    tracing_service = AsyncMock()
    tracing_service.query_traces_page.return_value = ([], None)
    service = SimpleTracesService(
        tracing_service=tracing_service,
        annotation_general_fields_service=AsyncMock(),
    )

    feedback = await service.query_session_feedback(
        project_id=uuid4(), user_id=uuid4(), session_id=_SESSION
    )

    assert feedback == []
    tracing_service.query_traces_page.assert_awaited_once()
