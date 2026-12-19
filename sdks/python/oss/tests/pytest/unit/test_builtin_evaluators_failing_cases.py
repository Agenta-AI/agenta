"""Failing cases and reference values for the built-in evaluators.

Most existing tests check that an evaluator passes when it should. An
evaluator that always returns success, or a score that is off by a constant,
passes those tests too. The cases here pin the other side: outputs that each
evaluator must reject, and exact scores at the threshold boundary.

Expected scores are worked out by hand in the comments, not read back from
the handler under test.
"""

import json

import httpx
import pytest

from agenta.sdk.engines.running.errors import (
    InvalidOutputsV0Error,
    WebhookServerV0Error,
)
from agenta.sdk.engines.running.handlers import (
    auto_contains_json_v0,
    auto_exact_match_v0,
    auto_json_diff_v0,
    auto_levenshtein_distance_v0,
    auto_regex_test_v0,
    auto_similarity_match_v0,
    auto_webhook_test_v0,
    field_match_test_v0,
    json_multi_field_match_v0,
)

_exact_match = auto_exact_match_v0.__wrapped__
_regex_test = auto_regex_test_v0.__wrapped__
_field_match = field_match_test_v0.__wrapped__
_json_multi_field = json_multi_field_match_v0.__wrapped__
_contains_json = auto_contains_json_v0.__wrapped__
_json_diff = auto_json_diff_v0.__wrapped__
_levenshtein = auto_levenshtein_distance_v0.__wrapped__
_similarity = auto_similarity_match_v0.__wrapped__
_webhook = auto_webhook_test_v0.__wrapped__


# ---------------------------------------------------------------------------
# Exact match
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "output, correct_answer",
    [
        ("paris", "Paris"),  # exact match is case sensitive
        ("Paris ", "Paris"),  # trailing whitespace is a difference
        ({"city": "Paris"}, "Paris"),  # dict output against a str answer
        ({"city": "Paris"}, {"city": "Rome"}),
    ],
)
def test_exact_match_fails_on_any_difference(output, correct_answer):
    result = _exact_match(inputs={"correct_answer": correct_answer}, outputs=output)

    assert result == {"success": False}


def test_exact_match_ignores_dict_key_order():
    result = _exact_match(
        inputs={"correct_answer": {"c": 3, "a": 1, "b": 2}},
        outputs={"b": 2, "c": 3, "a": 1},
    )

    assert result == {"success": True}


# ---------------------------------------------------------------------------
# Regex
# ---------------------------------------------------------------------------


def test_regex_fails_when_a_match_is_forbidden_and_the_pattern_matches():
    result = _regex_test(
        parameters={"regex_pattern": r"\d{3}", "regex_should_match": False},
        outputs="call 555 now",
    )

    assert result == {"success": False}


def test_regex_case_sensitive_by_default():
    result = _regex_test(parameters={"regex_pattern": "^yes$"}, outputs="YES")

    assert result == {"success": False}


# ---------------------------------------------------------------------------
# Field match
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "output",
    [
        '{"label": "spam"}',  # wrong value
        '{"other": "ham"}',  # field missing
        "label: ham",  # not JSON
        '["ham"]',  # JSON, but not an object
    ],
)
def test_field_match_fails_when_the_field_does_not_hold_the_answer(output):
    result = _field_match(
        parameters={"json_field": "label"},
        inputs={"correct_answer": "ham"},
        outputs=output,
    )

    assert result == {"success": False}


# ---------------------------------------------------------------------------
# JSON multi-field match
# ---------------------------------------------------------------------------


def test_multi_field_scores_each_field_and_averages():
    result = _json_multi_field(
        parameters={"fields": ["name", "address.city", "age"]},
        inputs={
            "correct_answer": {"name": "Ann", "address": {"city": "Rome"}, "age": 30}
        },
        outputs={"name": "Ann", "address": {"city": "Oslo"}, "age": 31},
    )

    # 1 of 3 fields matches.
    assert result == {
        "name": 1.0,
        "address.city": 0.0,
        "age": 0.0,
        "aggregate_score": pytest.approx(1 / 3),
    }


def test_multi_field_scores_zero_for_output_that_is_not_json():
    result = _json_multi_field(
        parameters={"fields": ["name", "age"]},
        inputs={"correct_answer": {"name": "Ann", "age": 30}},
        outputs="name=Ann age=30",
    )

    assert result == {"name": 0.0, "age": 0.0, "aggregate_score": 0.0}


# ---------------------------------------------------------------------------
# Contains JSON
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "output",
    [
        "no braces here",
        "{name: Ann}",  # braces, but not valid JSON
        "} reversed {",
    ],
)
def test_contains_json_fails_without_a_valid_json_object(output):
    assert _contains_json(outputs=output) == {"success": False}


# ---------------------------------------------------------------------------
# JSON diff
# ---------------------------------------------------------------------------


def test_json_diff_scores_zero_when_every_value_differs():
    result = _json_diff(
        parameters={"threshold": 0.5},
        inputs={"correct_answer": {"name": "Ann", "age": 30}},
        outputs={"name": "Bob", "age": 31},
    )

    assert result == {"score": 0.0, "success": False}


def test_json_diff_fails_just_below_the_threshold():
    # 2 of 3 keys match: score 2/3, below 0.7.
    result = _json_diff(
        parameters={"threshold": 0.7},
        inputs={"correct_answer": {"a": 1, "b": 2, "c": 3}},
        outputs={"a": 1, "b": 2, "c": 4},
    )

    assert result["score"] == pytest.approx(2 / 3)
    assert result["success"] is False


# ---------------------------------------------------------------------------
# Levenshtein distance
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "output, correct_answer, expected_score",
    [
        # kitten -> sitting: k->s, e->i, insert g. Distance 3, longest 7.
        ("kitten", "sitting", 1 - 3 / 7),
        # flaw -> lawn: delete f, insert n. Distance 2, longest 4.
        ("flaw", "lawn", 0.5),
        # No shared characters in any position: distance 3, longest 3.
        ("abc", "xyz", 0.0),
    ],
)
def test_levenshtein_reference_scores(output, correct_answer, expected_score):
    result = _levenshtein(
        parameters={"threshold": 0.1},
        inputs={"correct_answer": correct_answer},
        outputs=output,
    )

    assert result["score"] == pytest.approx(expected_score)


@pytest.mark.parametrize("threshold, expected_success", [(0.5, True), (0.51, False)])
def test_levenshtein_threshold_boundary(threshold, expected_success):
    # flaw vs lawn scores exactly 0.5.
    result = _levenshtein(
        parameters={"threshold": threshold},
        inputs={"correct_answer": "lawn"},
        outputs="flaw",
    )

    assert result["success"] is expected_success


def test_levenshtein_counts_case_when_case_sensitive():
    # One substitution (H -> h) over 5 characters.
    result = _levenshtein(
        parameters={"threshold": 0.9},
        inputs={"correct_answer": "hello"},
        outputs="Hello",
    )

    assert result == {"score": pytest.approx(0.8), "success": False}


# ---------------------------------------------------------------------------
# Similarity match
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("threshold, expected_success", [(0.75, True), (0.76, False)])
def test_similarity_threshold_boundary(threshold, expected_success):
    # abcd vs abcf: 3 matching characters, 8 characters in total.
    # ratio = 2 * 3 / 8 = 0.75.
    result = _similarity(
        parameters={"threshold": threshold},
        inputs={"correct_answer": "abcf"},
        outputs="abcd",
    )

    assert result["score"] == pytest.approx(0.75)
    assert result["success"] is expected_success


def test_similarity_scores_zero_for_disjoint_strings():
    result = _similarity(
        parameters={"threshold": 0.1},
        inputs={"correct_answer": "xyz"},
        outputs="abc",
    )

    assert result == {"score": 0.0, "success": False}


# ---------------------------------------------------------------------------
# Webhook response parsing
# ---------------------------------------------------------------------------

# A literal public IP skips DNS in the URL check, so no network is used.
_WEBHOOK_URL = "https://93.184.216.34/evaluate"


@pytest.fixture
def webhook_reply(monkeypatch):
    """Route the handler's httpx client to a canned reply and record the request."""

    sent = {}

    def install(status_code=200, body=None, content=None):
        def handler(request: httpx.Request) -> httpx.Response:
            sent["json"] = json.loads(request.content)
            if content is not None:
                return httpx.Response(status_code, content=content)
            return httpx.Response(status_code, json=body)

        real_client = httpx.AsyncClient

        def client_factory(*args, **kwargs):
            return real_client(transport=httpx.MockTransport(handler))

        monkeypatch.setattr(httpx, "AsyncClient", client_factory)
        return sent

    return install


async def _call_webhook(threshold=0.5):
    return await _webhook(
        parameters={"webhook_url": _WEBHOOK_URL, "threshold": threshold},
        inputs={"question": "2+2?", "correct_answer": "4"},
        outputs="5",
    )


async def test_webhook_numeric_score_below_threshold_fails(webhook_reply):
    sent = webhook_reply(body=0.3)

    result = await _call_webhook(threshold=0.5)

    assert result == {"score": 0.3, "success": False}
    assert sent["json"] == {
        "inputs": {"question": "2+2?", "correct_answer": "4"},
        "output": "5",
    }


async def test_webhook_numeric_score_at_threshold_passes(webhook_reply):
    webhook_reply(body=0.5)

    result = await _call_webhook(threshold=0.5)

    assert result == {"score": 0.5, "success": True}


async def test_webhook_dict_reply_is_returned_as_is(webhook_reply):
    webhook_reply(body={"score": 0.1, "success": False, "reason": "wrong sum"})

    result = await _call_webhook()

    assert result == {"score": 0.1, "success": False, "reason": "wrong sum"}


async def test_webhook_list_reply_is_rejected(webhook_reply):
    webhook_reply(body=[0.9])

    with pytest.raises(InvalidOutputsV0Error):
        await _call_webhook()


async def test_webhook_server_error_is_raised_not_scored(webhook_reply):
    webhook_reply(status_code=500, body={"detail": "boom"})

    with pytest.raises(WebhookServerV0Error):
        await _call_webhook()
