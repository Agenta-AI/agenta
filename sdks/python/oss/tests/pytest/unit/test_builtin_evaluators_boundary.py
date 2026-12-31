import pytest

from agenta.sdk.engines.running.errors import (
    InvalidConfigurationParameterV0Error,
    InvalidInputV0Error,
    InvalidOutputsV0Error,
)
from agenta.sdk.engines.running.handlers import (
    auto_contains_all_v0,
    auto_contains_any_v0,
    auto_json_diff_v0,
)


def _unwrap(fn):
    return getattr(fn, "__wrapped__", fn)


@pytest.mark.parametrize("handler", [auto_contains_any_v0, auto_contains_all_v0])
@pytest.mark.parametrize("bad_substrings", [["ok", None], [123], [None]])
def test_contains_evaluators_reject_non_string_substrings_before_strip(
    handler, bad_substrings
):
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _unwrap(handler)(parameters={"substrings": bad_substrings}, outputs="ok")


@pytest.mark.parametrize("handler", [auto_contains_any_v0, auto_contains_all_v0])
def test_contains_evaluators_strip_valid_substrings(handler):
    assert _unwrap(handler)(
        parameters={"substrings": [" hello "]}, outputs="hello world"
    ) == {"success": True}


@pytest.mark.parametrize("malformed_json", ["null", "[1, 2]", "123", '"just a string"'])
def test_auto_json_diff_rejects_non_dict_json_correct_answer(malformed_json):
    with pytest.raises(InvalidInputV0Error):
        _unwrap(auto_json_diff_v0)(
            parameters={},
            inputs={"correct_answer": malformed_json},
            outputs={"a": 1},
        )


@pytest.mark.parametrize("malformed_json", ["null", "[1, 2]", "123", '"just a string"'])
def test_auto_json_diff_rejects_non_dict_json_outputs(malformed_json):
    with pytest.raises(InvalidOutputsV0Error):
        _unwrap(auto_json_diff_v0)(
            parameters={},
            inputs={"correct_answer": {"a": 1}},
            outputs=malformed_json,
        )


@pytest.mark.parametrize("bad_threshold", [0.0, -0.1, 1.5, True])
def test_auto_json_diff_rejects_invalid_or_zero_threshold(bad_threshold):
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _unwrap(auto_json_diff_v0)(
            parameters={"threshold": bad_threshold},
            inputs={"correct_answer": {"a": 1}},
            outputs={"a": 1},
        )
