from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from utils.polling import wait_for_response


def test_wait_for_response_fails_when_record_never_arrives():
    response = SimpleNamespace(status_code=200, json=lambda: {"count": 0})
    api = Mock(return_value=response)

    with pytest.raises(TimeoutError, match=r"GET /traces after 2 attempts"):
        wait_for_response(
            api,
            "GET",
            "/traces",
            condition_fn=lambda item: item.json()["count"] == 1,
            max_retries=2,
            initial_delay=0,
        )

    assert api.call_count == 2


def test_wait_for_response_retries_until_status_and_condition_match():
    unavailable = SimpleNamespace(status_code=503)
    pending = SimpleNamespace(status_code=200, json=lambda: {})
    ready = SimpleNamespace(status_code=200, json=lambda: {"count": 1})
    api = Mock(side_effect=[unavailable, pending, ready])

    result = wait_for_response(
        api,
        "POST",
        "/traces/query",
        json={"limit": 1},
        condition_fn=lambda item: item.json()["count"] == 1,
        max_retries=3,
        initial_delay=0,
    )

    assert result is ready
    api.assert_called_with("POST", "/traces/query", json={"limit": 1})


def test_wait_for_response_surfaces_an_unexpected_predicate_error():
    api = Mock(return_value=SimpleNamespace(status_code=200))
    condition = Mock(side_effect=RuntimeError("predicate failed"))

    with pytest.raises(RuntimeError, match="predicate failed"):
        wait_for_response(
            api,
            "GET",
            "/traces",
            condition_fn=condition,
            max_retries=2,
            initial_delay=0,
        )

    api.assert_called_once_with("GET", "/traces")
