"""Unit tests for empty lists and objects in the JSON diff comparison."""

import pytest

from agenta.sdk.engines.running.handlers import (
    _compare_jsons,
    _execute_match_diff,
    _flatten_json,
    auto_json_diff_v0,
)

_json_diff = auto_json_diff_v0.__wrapped__


def test_empty_containers_are_kept_as_values():
    assert _flatten_json({"a": 1, "tags": [], "meta": {}, "rows": [[], {}]}) == {
        "a": 1,
        "tags": [],
        "meta": {},
        "rows.0": [],
        "rows.1": {},
    }


@pytest.mark.parametrize(
    "gold,output",
    [
        ({"a.b": 1, "a": {"b": []}}, {"a.b": 2, "a": {"b": []}}),
        ({"a": {"b": []}, "a.b": 1}, {"a": {"b": []}, "a.b": 2}),
        ({"rows.0": 1, "rows": [[]]}, {"rows.0": 2, "rows": [[]]}),
    ],
)
def test_empty_container_does_not_hide_a_dotted_key_with_the_same_path(gold, output):
    assert _compare_jsons(gold, output, {}) == 0.0


@pytest.mark.parametrize(
    "gold,output",
    [
        ({"a.b": [], "a": {"b": {}}}, {"a": {"b": {}}, "a.b": []}),
        ({"rows.0": [], "rows": [{}]}, {"rows": [{}], "rows.0": []}),
    ],
)
def test_two_empty_containers_at_one_path_do_not_depend_on_key_order(gold, output):
    assert _flatten_json(gold) == _flatten_json(output)
    assert _compare_jsons(gold, output, {}) == 1.0


@pytest.mark.parametrize(
    "gold,output",
    [
        ({"A": 1, "a": []}, {"A": 2, "a": []}),
        ({"a": [], "A": 1}, {"a": [], "A": 2}),
        ({"Rows.0": 1, "rows": [[]]}, {"Rows.0": 2, "rows": [[]]}),
        ({"rows": [{}], "Rows.0": 1}, {"rows": [{}], "Rows.0": 2}),
    ],
)
def test_empty_container_does_not_hide_a_scalar_after_case_folding(gold, output):
    settings = {"case_insensitive_keys": True}

    assert _compare_jsons(gold, output, settings) == 0.0
    assert _json_diff(
        parameters={"threshold": 1.0, "case_insensitive_keys": True},
        inputs={"correct_answer": gold},
        outputs=output,
    ) == {"score": 0.0, "success": False}


def test_case_folded_empty_containers_do_not_depend_on_key_order():
    gold = {"A": [], "a": {}}
    output = {"a": {}, "A": []}

    assert _compare_jsons(gold, output, {"case_insensitive_keys": True}) == 1.0


def test_case_insensitive_keys_still_match_empty_containers():
    gold = {"Name": "Ann", "Tags": [], "Meta": {}}
    output = {"name": "Ann", "tags": [], "meta": {}}

    assert _compare_jsons(gold, output, {"case_insensitive_keys": True}) == 1.0
    assert _compare_jsons(gold, output, {}) == 0.0


def test_expected_empty_list_does_not_match_a_non_empty_list():
    gold = {"a": 1, "tags": []}
    output = {"a": 1, "tags": ["spam"]}

    assert _compare_jsons(gold, output, {}) == 0.5


def test_expected_empty_list_does_not_match_a_missing_key():
    gold = {"a": 1, "tags": []}
    output = {"a": 1}

    assert _compare_jsons(gold, output, {}) == 0.5


@pytest.mark.parametrize(
    "doc",
    [
        {"items": []},
        {"filters": {}},
        {"user": {"name": "Ann", "roles": []}},
    ],
)
def test_identical_documents_with_empty_containers_score_full(doc):
    assert _compare_jsons(doc, doc, {}) == 1.0
    assert _compare_jsons(doc, doc, {"predict_keys": True}) == 1.0


def test_empty_list_and_empty_object_are_different_types_in_schema_mode():
    gold = {"a": 1, "items": []}
    output = {"a": 1, "items": {}}

    assert _compare_jsons(gold, output, {"compare_schema_only": True}) == 0.5


def test_expected_empty_list_does_not_match_a_non_empty_list_in_schema_mode():
    gold = {"a": 1, "errors": []}
    output = {"a": 1, "errors": ["timeout"]}

    assert _compare_jsons(gold, output, {"compare_schema_only": True}) == 0.5


def test_output_only_empty_list_counts_with_predict_keys():
    gold = {"a": 1}
    output = {"a": 1, "extra": []}

    assert _compare_jsons(gold, output, {"predict_keys": True}) == 0.5


def test_auto_json_diff_fails_output_that_fills_an_expected_empty_list():
    result = _json_diff(
        parameters={"threshold": 1.0},
        inputs={"correct_answer": {"status": "ok", "errors": []}},
        outputs={"status": "ok", "errors": ["timeout"]},
    )

    assert result == {"score": 0.5, "success": False}


def test_auto_json_diff_passes_identical_document_with_empty_list():
    result = _json_diff(
        parameters={"threshold": 0.5},
        inputs={"correct_answer": {"items": []}},
        outputs='{"items": []}',
    )

    assert result == {"score": 1.0, "success": True}


@pytest.mark.parametrize("diff", ["full", "strict"])
def test_match_diff_scores_identical_document_with_empty_list(diff):
    doc = '{"items": []}'

    assert _execute_match_diff(doc, doc, diff=diff, case_sensitive=True) == 1.0
