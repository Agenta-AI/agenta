import pytest
from agenta.sdk.engines.running.errors import (
    InvalidConfigurationParameterV0Error,
    SemanticSimilarityV0Error,
)
from agenta.sdk.engines.running.handlers import (
    _compute_similarity,
    auto_contains_json_v0,
    code_v0,
    match_v0,
)
from agenta.sdk.engines.running import handlers


@pytest.mark.parametrize(
    ("output", "success"),
    [
        ("The results follow: [1, 2, 3].", True),
        ('Heading {example}\n```json\n{"answer": true}\n```', True),
        ('{"first": 1}\n{"second": 2}', True),
        ("This is not structured data.", False),
        ('{"answer": } and [1, 2,]', False),
    ],
)
def test_contains_json_checks_for_a_complete_object_or_array(output, success):
    assert auto_contains_json_v0.__wrapped__(outputs=output) == {"success": success}


@pytest.mark.parametrize(
    ("left", "right"),
    [([1.0, 1.0], [1.0]), ([], []), ([float("nan"), 1.0], [1.0, 1.0])],
)
def test_cosine_rejects_invalid_embeddings_before_scoring(left, right):
    with pytest.raises(SemanticSimilarityV0Error):
        _compute_similarity(left, right)


def test_cosine_preserves_defined_scores_for_valid_vectors():
    assert _compute_similarity([1.0, 0.0], [3.0, 4.0]) == pytest.approx(0.6)
    assert _compute_similarity([0.0, 0.0], [3.0, 4.0]) == 0.0


@pytest.mark.asyncio
async def test_custom_code_evaluator_honours_a_zero_threshold(monkeypatch):
    async def return_zero(**_kwargs):
        return 0.0

    monkeypatch.setattr(handlers, "run_code_safely", return_zero)
    result = await code_v0.__wrapped__(parameters={"code": "unused", "threshold": 0})
    assert result == {"score": 0.0, "success": True}


@pytest.mark.asyncio
@pytest.mark.parametrize("keys", [("duplicate", "duplicate"), ("success",), ("score",)])
async def test_match_evaluator_rejects_keys_that_overwrite_other_results(keys):
    matchers = [{"key": key, "target": "$.outputs", "match": "valid"} for key in keys]
    with pytest.raises(InvalidConfigurationParameterV0Error):
        await match_v0(parameters={"matchers": matchers}, outputs="ok")


@pytest.mark.asyncio
async def test_match_evaluator_rejects_duplicate_nested_keys():
    child = {"key": "field", "target": "$.outputs", "match": "valid"}
    parent = {"key": "parent", "target": "$.outputs", "matchers": [child, child]}
    with pytest.raises(InvalidConfigurationParameterV0Error):
        await match_v0(parameters={"matchers": [parent]}, outputs="ok")
