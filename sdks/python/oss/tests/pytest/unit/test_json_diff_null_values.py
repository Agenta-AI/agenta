"""Unit tests for null field values in the JSON diff comparison.

`_compare_jsons` read both flattened documents with `.get(key, None)` and
scored a key only when both values were `is not None`. That made a JSON
`null` look the same as a missing key, so a field that is `null` in both
the expected answer and the output scored 0. A document compared with an
identical copy of itself then scored below 1.0 and could fail the threshold.

A missing key and a `null` value are still different: the negative controls
below keep every mismatch at 0.
"""

import pytest

from agenta.sdk.engines.running.handlers import (
    _compare_jsons,
    _execute_match_diff,
    auto_json_diff_v0,
)

_json_diff = auto_json_diff_v0.__wrapped__


def test_identical_documents_with_a_null_field_score_full():
    doc = {"name": "Ann", "middle_name": None}

    assert _compare_jsons(doc, doc, {}) == 1.0


def test_nested_null_in_both_documents_matches():
    gold = {"user": {"name": "Ann", "phone": None}, "tags": ["a", None]}
    output = {"user": {"name": "Ann", "phone": None}, "tags": ["a", None]}

    assert _compare_jsons(gold, output, {}) == 1.0


def test_null_in_both_documents_matches_in_schema_only_mode():
    gold = {"name": "Ann", "middle_name": None}
    output = {"name": "Bob", "middle_name": None}

    assert _compare_jsons(gold, output, {"compare_schema_only": True}) == 1.0


def test_null_in_both_documents_matches_with_predict_keys():
    gold = {"name": "Ann", "middle_name": None}
    output = {"name": "Ann", "middle_name": None}

    assert _compare_jsons(gold, output, {"predict_keys": True}) == 1.0


@pytest.mark.parametrize(
    "output",
    [
        {"name": "Ann"},  # key missing in the output
        {"name": "Ann", "middle_name": "Lee"},  # value where null was expected
    ],
)
def test_expected_null_does_not_match_a_missing_key_or_a_value(output):
    gold = {"name": "Ann", "middle_name": None}

    assert _compare_jsons(gold, output, {}) == 0.5


def test_expected_value_does_not_match_null():
    gold = {"name": "Ann", "middle_name": "Lee"}
    output = {"name": "Ann", "middle_name": None}

    assert _compare_jsons(gold, output, {}) == 0.5


def test_output_only_null_key_does_not_count_with_predict_keys():
    gold = {"name": "Ann"}
    output = {"name": "Ann", "middle_name": None}

    assert _compare_jsons(gold, output, {"predict_keys": True}) == 0.5


def test_auto_json_diff_passes_identical_documents_with_null_fields():
    doc = {"id": 7, "name": "Ann", "middle_name": None, "nickname": None}

    result = _json_diff(
        parameters={"threshold": 0.9},
        inputs={"correct_answer": doc},
        outputs=doc,
    )

    assert result == {"score": 1.0, "success": True}


def test_match_diff_scores_identical_documents_with_null_fields_full():
    doc = '{"id": 7, "name": "Ann", "middle_name": null}'

    assert _execute_match_diff(doc, doc, "full", True) == 1.0
