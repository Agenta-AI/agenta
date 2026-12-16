import pytest
from agenta.sdk.engines.running.handlers import json_multi_field_match_v0


@pytest.mark.parametrize(
    "path", ["person.nickname", "$.person.nickname", "/person/nickname"]
)
@pytest.mark.parametrize(
    ("expected_person", "actual_person", "score"),
    [
        ({}, {}, 0.0),
        ({"nickname": None}, {}, 0.0),
        ({}, {"nickname": None}, 0.0),
        ({"nickname": None}, {"nickname": None}, 1.0),
    ],
)
def test_field_matching_distinguishes_missing_paths_from_explicit_null(
    path, expected_person, actual_person, score
):
    result = json_multi_field_match_v0.__wrapped__(
        parameters={"fields": ["person.name", path]},
        inputs={"correct_answer": {"person": {"name": "Ann", **expected_person}}},
        outputs={"person": {"name": "Ann", **actual_person}},
    )

    assert result == {
        "person.name": 1.0,
        path: score,
        "aggregate_score": (1.0 + score) / 2,
    }
