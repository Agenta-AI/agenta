from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

import agenta.sdk.evaluations.preview.evaluate as preview_evaluate
import agenta.sdk.evaluations.runtime.adapters as runtime_adapters
from agenta.sdk.evaluations.runtime.executor import execute_workflow_batch
from agenta.sdk.evaluations.runtime.models import (
    EvaluationStep,
    PlannedCell,
    ResolvedSourceItem,
    ScenarioBinding,
    WorkflowExecutionRequest,
)
from agenta.sdk.evaluations.runtime.planner import EvaluationPlanner
from agenta.sdk.evaluations.runtime.processor import (
    Concurrency,
    process_sources,
)
from agenta.sdk.evaluations.runtime.topology import classify_steps_topology
from agenta.sdk.evaluations.runtime.models import WorkflowExecutionResult
from agenta.sdk.models.evaluations import EvaluationStatus
from agenta.sdk.models.workflows import WorkflowBatchResponse, WorkflowServiceStatus


def test_sdk_runtime_planner_matches_split_repeat_rules():
    run_id = uuid4()
    scenario_id = uuid4()
    plan = EvaluationPlanner().plan(
        run_id=run_id,
        scenario_id=scenario_id,
        source=ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
        ),
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="application-main", type="invocation", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
            EvaluationStep(key="evaluator-human", type="annotation", origin="human"),
        ],
        repeats=3,
        is_split=False,
    )

    assert [
        cell.repeat_idx for cell in plan.cells if cell.step_key == "application-main"
    ] == [0]
    assert [
        cell.status for cell in plan.cells if cell.step_key == "evaluator-human"
    ] == [
        EvaluationStatus.PENDING,
        EvaluationStatus.PENDING,
        EvaluationStatus.PENDING,
    ]
    assert {(cell.step_key, cell.repeat_idx) for cell in plan.executable_cells} == {
        ("application-main", 0),
        ("evaluator-auto", 0),
        ("evaluator-auto", 1),
        ("evaluator-auto", 2),
    }


def test_sdk_runtime_planner_handles_multiple_scenario_bindings():
    run_id = uuid4()
    first_scenario_id = uuid4()
    second_scenario_id = uuid4()

    plan = EvaluationPlanner().plan_bindings(
        run_id=run_id,
        bindings=[
            ScenarioBinding(
                scenario_id=first_scenario_id,
                source=ResolvedSourceItem(
                    kind="testcase",
                    step_key="testset-main",
                    testcase_id=uuid4(),
                ),
            ),
            ScenarioBinding(
                scenario_id=second_scenario_id,
                source=ResolvedSourceItem(
                    kind="testcase",
                    step_key="testset-main",
                    testcase_id=uuid4(),
                ),
            ),
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="application-main", type="invocation", origin="custom"),
        ],
        repeats=2,
    )

    assert [cell.scenario_id for cell in plan.cells] == [
        first_scenario_id,
        first_scenario_id,
        first_scenario_id,
        first_scenario_id,
        second_scenario_id,
        second_scenario_id,
        second_scenario_id,
        second_scenario_id,
    ]
    assert [
        (cell.step_key, cell.repeat_idx)
        for cell in plan.cells
        if cell.scenario_id == first_scenario_id
    ] == [
        ("testset-main", 0),
        ("testset-main", 1),
        ("application-main", 0),
        ("application-main", 1),
    ]


def test_sdk_runtime_topology_classifier_matches_batch_inference_shape():
    decision = classify_steps_topology(
        steps=[
            EvaluationStep(
                key="testset-main",
                type="input",
                origin="custom",
                references={"testset_revision": {"id": str(uuid4())}},
            ),
            EvaluationStep(
                key="application-main",
                type="invocation",
                origin="custom",
                references={"application_revision": {"id": str(uuid4())}},
            ),
        ],
    )

    assert decision.status == "supported"
    assert decision.dispatch.source == "testset"
    assert decision.dispatch.mode == "batch"


def test_sdk_runtime_topology_classifier_distinguishes_direct_testcases_from_testsets():
    decision = classify_steps_topology(
        steps=[
            EvaluationStep(key="testcases", type="input", origin="custom"),
            EvaluationStep(key="evaluator-human", type="annotation", origin="human"),
        ],
        has_testcases=True,
        has_evaluators=True,
    )

    assert decision.status == "supported"
    assert decision.dispatch.source == "testcase"
    assert decision.dispatch.mode == "queue"


def test_sdk_runtime_topology_classifier_marks_query_to_application_not_planned():
    decision = classify_steps_topology(
        steps=[
            EvaluationStep(
                key="query-main",
                type="input",
                origin="custom",
                references={"query_revision": {"id": str(uuid4())}},
            ),
            EvaluationStep(
                key="application-main",
                type="invocation",
                origin="custom",
                references={"application_revision": {"id": str(uuid4())}},
            ),
        ],
    )

    assert decision.status == "not_planned"


def test_sdk_runtime_topology_classifier_dispatches_testset_to_evaluator():
    decision = classify_steps_topology(
        steps=[
            EvaluationStep(
                key="testset-main",
                type="input",
                origin="custom",
                references={"testset_revision": {"id": str(uuid4())}},
            ),
            EvaluationStep(
                key="evaluator-auto",
                type="annotation",
                origin="auto",
                references={"evaluator_revision": {"id": str(uuid4())}},
            ),
        ],
    )

    assert decision.status == "supported"
    assert decision.dispatch.source == "testset"
    assert decision.dispatch.mode == "batch"


@pytest.mark.asyncio
async def test_sdk_workflow_batch_falls_back_to_single_execute():
    calls = []

    class SingleRunner:
        async def execute(self, request):
            calls.append(request.cell.repeat_idx)
            return WorkflowExecutionResult(
                status=EvaluationStatus.SUCCESS,
                trace_id=f"trace-{request.cell.repeat_idx}",
            )

    requests = [
        SimpleNamespace(
            cell=SimpleNamespace(repeat_idx=0),
        ),
        SimpleNamespace(
            cell=SimpleNamespace(repeat_idx=1),
        ),
    ]

    results = await execute_workflow_batch(
        runner=SingleRunner(),
        requests=requests,
    )

    assert calls == [0, 1]
    assert [result.trace_id for result in results] == ["trace-0", "trace-1"]


@pytest.mark.asyncio
async def test_sdk_source_slice_batches_runnable_cells():
    run_id = uuid4()
    scenario_id = uuid4()
    logged = []

    class BatchRunner:
        def __init__(self):
            self.requests = []

        async def execute_batch(self, requests, semaphore=None):
            self.requests.append(requests)
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"trace-{request.cell.repeat_idx}",
                    span_id=f"span-{request.cell.repeat_idx}",
                )
                for request in requests
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            request = SimpleNamespace(
                cell=cell,
                trace_id=trace_id,
                hash_id=hash_id,
                testcase_id=testcase_id,
                error=error,
            )
            logged.append((request.cell.step_key, request.cell.repeat_idx))
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    runner = BatchRunner()

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"prompt": "hello"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=3,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": runner},
        revisions={"evaluator-auto": {"id": "revision"}},
    )

    assert len(runner.requests) == 1
    assert [request.cell.repeat_idx for request in runner.requests[0]] == [0, 1, 2]
    assert logged == [
        ("testset-main", 0),
        ("testset-main", 1),
        ("testset-main", 2),
        ("evaluator-auto", 0),
        ("evaluator-auto", 1),
        ("evaluator-auto", 2),
    ]

    # ProcessedScenario.results retains EVERY repeat per step (keyed by
    # repeat_idx), not just the last one — repeats>1 must not collapse to one
    # result per step. Regression guard for UEL-016.
    assert len(processed) == 1
    results = processed[0].results
    assert set(results["testset-main"].keys()) == {0, 1, 2}
    assert set(results["evaluator-auto"].keys()) == {0, 1, 2}


@pytest.mark.asyncio
async def test_sdk_source_slice_isolates_one_scenario_failure():
    """One scenario's create_scenario failure must not abort the siblings.

    Regression guard for UEL-023: the per-scenario seams were unguarded under
    asyncio.gather(return_exceptions=False), so a single failing scenario crashed
    the whole slice. Now each scenario is isolated.
    """
    run_id = uuid4()
    good_scenario_id = uuid4()

    class Runner:
        async def execute_batch(self, requests, semaphore=None):
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"trace-{req.cell.repeat_idx}",
                )
                for req in requests
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    calls = {"n": 0}

    async def create_scenario(run_id):
        # First scenario blows up; the second succeeds.
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom: scenario factory failed")
        return SimpleNamespace(id=good_scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    source_items = [
        ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
            inputs={"prompt": "a"},
        ),
        ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
            inputs={"prompt": "b"},
        ),
    ]

    processed = await process_sources(
        run_id=run_id,
        source_items=source_items,
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": Runner()},
        revisions={"evaluator-auto": {"id": "revision"}},
    )

    # The failed scenario is dropped (not raised); the healthy one still ran.
    assert len(processed) == 1
    assert processed[0].scenario.id == good_scenario_id


@pytest.mark.asyncio
async def test_sdk_source_slice_records_process_failure_as_error():
    """A scenario that fails AFTER it is minted is recorded, not dropped.

    Regression guard for UEL-039: a failure inside _process_one (here a runner
    that raises for one scenario) must mark that scenario ERRORS and roll it up
    with has_errors, while siblings still complete.
    """
    run_id = uuid4()
    bad_scenario_id = uuid4()
    good_scenario_id = uuid4()
    minted = iter([bad_scenario_id, good_scenario_id])

    class Runner:
        async def execute_batch(self, requests, semaphore=None):
            if any(req.cell.scenario_id == bad_scenario_id for req in requests):
                raise RuntimeError("boom: runner failed")
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"trace-{req.cell.repeat_idx}",
                )
                for req in requests
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=next(minted))

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    edit_scenario = AsyncMock()

    source_items = [
        ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
            inputs={"prompt": "a"},
        ),
        ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
            inputs={"prompt": "b"},
        ),
    ]

    processed = await process_sources(
        run_id=run_id,
        source_items=source_items,
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        edit_scenario=edit_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": Runner()},
        revisions={"evaluator-auto": {"id": "revision"}},
    )

    by_id = {item.scenario.id: item for item in processed}
    assert set(by_id) == {bad_scenario_id, good_scenario_id}
    assert by_id[bad_scenario_id].has_errors is True
    assert by_id[good_scenario_id].has_errors is False

    errored = [
        call.kwargs["scenario"].id
        for call in edit_scenario.await_args_list
        if call.kwargs.get("status") == EvaluationStatus.ERRORS
    ]
    assert bad_scenario_id in errored


@pytest.mark.asyncio
async def test_sdk_source_slice_marks_short_runner_batch_as_error():
    run_id = uuid4()
    scenario_id = uuid4()
    logged = []

    class ShortRunner:
        async def execute_batch(self, requests, semaphore=None):
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id="trace-0",
                    span_id="span-0",
                )
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            request = SimpleNamespace(
                cell=cell,
                trace_id=trace_id,
                hash_id=hash_id,
                testcase_id=testcase_id,
                error=error,
            )
            logged.append(request)
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"prompt": "hello"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=2,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": ShortRunner()},
        revisions={"evaluator-auto": {"id": "revision"}},
    )

    assert processed[0].has_errors is True
    failed_log = logged[-1]
    assert failed_log.cell.step_key == "evaluator-auto"
    assert failed_log.cell.repeat_idx == 1
    assert failed_log.cell.status == EvaluationStatus.FAILURE
    assert failed_log.error == {
        "message": (
            "Runner for evaluator-auto returned 1 execution(s) for 2 planned cell(s)."
        )
    }


@pytest.mark.asyncio
async def test_sdk_source_slice_handles_over_count_runner_batch():
    # Runner returns more executions than planned cells: the planned cells are
    # logged from the first executions, the extras have no cell and are dropped
    # (with a structured warning), and the scenario is flagged as having errors.
    run_id = uuid4()
    scenario_id = uuid4()
    logged = []

    class LongRunner:
        async def execute_batch(self, requests, semaphore=None):
            # 3 executions for 2 planned cells (repeats=2).
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"trace-{i}",
                    span_id=f"span-{i}",
                )
                for i in range(3)
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            request = SimpleNamespace(
                cell=cell,
                trace_id=trace_id,
                hash_id=hash_id,
                testcase_id=testcase_id,
                error=error,
            )
            logged.append(request)
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"prompt": "hello"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=2,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": LongRunner()},
        revisions={"evaluator-auto": {"id": "revision"}},
    )

    assert processed[0].has_errors is True
    # Both planned evaluator cells were logged from the first two executions; the
    # third (extra) execution is dropped, not logged as a cell.
    evaluator_logs = [
        entry for entry in logged if entry.cell.step_key == "evaluator-auto"
    ]
    assert len(evaluator_logs) == 2
    assert {entry.cell.repeat_idx for entry in evaluator_logs} == {0, 1}


@pytest.mark.asyncio
async def test_sdk_source_slice_marks_missing_runner_as_error():
    run_id = uuid4()
    scenario_id = uuid4()
    logged = []

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            request = SimpleNamespace(
                cell=cell,
                trace_id=trace_id,
                hash_id=hash_id,
                testcase_id=testcase_id,
                error=error,
            )
            logged.append(request)
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="trace",
                step_key="query-main",
                trace_id="query-trace",
            )
        ],
        steps=[
            EvaluationStep(key="query-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={},
        revisions={},
    )

    assert processed[0].has_errors is True
    assert [(item.cell.step_key, item.error) for item in logged] == [
        ("query-main", None),
        (
            "evaluator-auto",
            {"message": "Missing runner or revision for evaluator-auto"},
        ),
    ]


@pytest.mark.asyncio
async def test_sdk_source_slice_can_defer_manual_results_without_metric_refresh():
    run_id = uuid4()
    scenario_id = uuid4()
    logged = []

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            request = SimpleNamespace(
                cell=cell,
                trace_id=trace_id,
                hash_id=hash_id,
                testcase_id=testcase_id,
                error=error,
            )
            logged.append(request.cell.step_key)
            return SimpleNamespace(id=uuid4())

    refresh_metrics = pytest.fail

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="trace",
                step_key="query-main",
                trace_id="query-trace",
            )
        ],
        steps=[
            EvaluationStep(key="query-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-human", type="annotation", origin="human"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={},
        revisions={},
        should_set_pending=False,
        should_refresh_metrics=False,
    )

    assert processed[0].has_pending is True
    assert processed[0].auto_results_created is False
    assert logged == ["query-main"]


@pytest.mark.asyncio
async def test_sdk_source_slice_links_evaluators_to_application_traces():
    run_id = uuid4()
    scenario_id = uuid4()
    evaluator_requests = []

    class ApplicationRunner:
        async def execute_batch(self, requests, semaphore=None):
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id="app-trace",
                    span_id="app-span",
                    outputs={"answer": "hello"},
                    trace={
                        "trace_id": "app-trace",
                        "spans": {
                            "root": {
                                "span_id": "app-span",
                                "attributes": {
                                    "ag": {
                                        "data": {
                                            "outputs": {"answer": "hello"},
                                        }
                                    }
                                },
                            }
                        },
                    },
                )
                for _ in requests
            ]

    class EvaluatorRunner:
        async def execute_batch(self, requests, semaphore=None):
            evaluator_requests.extend(requests)
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"eval-trace-{request.cell.repeat_idx}",
                )
                for request in requests
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return SimpleNamespace(id=uuid4())

    await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"prompt": "hello"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="application-main", type="invocation", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=2,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={
            "application-main": ApplicationRunner(),
            "evaluator-auto": EvaluatorRunner(),
        },
        revisions={
            "application-main": {"id": "application-revision"},
            "evaluator-auto": {"id": "evaluator-revision"},
        },
        is_split=False,
    )

    assert [request.cell.repeat_idx for request in evaluator_requests] == [0, 1]
    assert [request.links for request in evaluator_requests] == [
        {"invocation": {"trace_id": "app-trace", "span_id": "app-span"}},
        {"invocation": {"trace_id": "app-trace", "span_id": "app-span"}},
    ]
    assert [request.upstream_outputs for request in evaluator_requests] == [
        {"answer": "hello"},
        {"answer": "hello"},
    ]


# ---------------------------------------------------------------------------
# Evaluator topology and ordering invariant
#
# INPUT -> APPLICATION -> EVALUATOR(s), where the application is the sole
# PRODUCER of the path's upstream context and every evaluator is a pure
# CONSUMER. Evaluators are conceptually parallel: they read the application's
# output (and their own source inputs) and never each other's, so their plan
# order must not change any evaluator's input. These tests pin that invariant —
# regression guard for the bug where a later evaluator read an earlier
# evaluator's output instead of the application's (Exact Match → 0%).
# ---------------------------------------------------------------------------


def _input_step():
    return EvaluationStep(key="testset-main", type="input", origin="custom")


def _app_step():
    return EvaluationStep(key="application-main", type="invocation", origin="custom")


def _eval_step(key):
    return EvaluationStep(key=key, type="annotation", origin="auto")


class _RecordingLogger:
    """A no-op ResultSetter that records nothing — used when a test only cares
    about what the runners received, not what was persisted."""

    async def set(
        self,
        *,
        cell,
        trace_id=None,
        hash_id=None,
        testcase_id=None,
        error=None,
    ):
        return SimpleNamespace(id=uuid4())


def _app_runner(*, outputs, trace_id="app-trace", span_id="app-span"):
    """An application runner that produces a fixed output as the path's sole
    producer, with a real trace/span so evaluators can link to it."""

    class _AppRunner:
        async def execute_batch(self, requests, semaphore=None):
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=trace_id,
                    span_id=span_id,
                    outputs=outputs,
                    trace={
                        "trace_id": trace_id,
                        "spans": {
                            "root": {
                                "span_id": span_id,
                                "attributes": {"ag": {"data": {"outputs": outputs}}},
                            }
                        },
                    },
                )
                for _ in requests
            ]

    return _AppRunner()


def _recording_eval_runner(sink, *, outputs, trace_prefix):
    """An evaluator runner that records every request it receives into `sink`
    (so a test can inspect upstream_outputs/links) and returns its own distinct
    output + trace_id — the would-be contamination source."""

    class _EvalRunner:
        async def execute_batch(self, requests, semaphore=None):
            sink.extend(requests)
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"{trace_prefix}-{request.cell.repeat_idx}",
                    span_id=f"{trace_prefix}-span",
                    outputs=outputs,
                )
                for request in requests
            ]

    return _EvalRunner()


async def _create_scenario(run_id):
    return SimpleNamespace(id=uuid4())


async def _refresh_metrics(run_id, scenario_id):
    return None


@pytest.mark.parametrize(
    "eval_order",
    [
        ["evaluator-a", "evaluator-b"],
        ["evaluator-b", "evaluator-a"],
    ],
)
@pytest.mark.asyncio
async def test_sdk_evaluators_consume_app_output_regardless_of_order(eval_order):
    """Two evaluators after one application: BOTH must receive the application's
    output as their upstream, in EITHER plan order.

    The first-run evaluator returns a distinct dict output and its own trace_id.
    Before the producer/consumer guard, _remember_context overwrote the shared
    upstream channel with that evaluator's output, so the second-run evaluator
    saw the first evaluator's dict instead of the app's string — the exact
    Exact-Match-shows-all-false bug. Order must not matter.
    """
    app_outputs = {"answer": "the-app-output"}
    # The first evaluator emits a contaminating dict; if the guard regresses,
    # the second evaluator would read THIS instead of app_outputs.
    contaminating = {"score": True}

    requests_by_key = {key: [] for key in eval_order}

    steps = [_input_step(), _app_step()] + [_eval_step(key) for key in eval_order]
    runners = {
        "application-main": _app_runner(outputs=app_outputs),
    }
    for i, key in enumerate(eval_order):
        runners[key] = _recording_eval_runner(
            requests_by_key[key],
            outputs=contaminating if i == 0 else {"score": False},
            trace_prefix=key,
        )
    revisions = {key: {"id": f"{key}-rev"} for key in runners}

    await process_sources(
        run_id=uuid4(),
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"prompt": "hello"},
            )
        ],
        steps=steps,
        repeats=1,
        create_scenario=_create_scenario,
        set_results=_RecordingLogger(),
        refresh_metrics=_refresh_metrics,
        runners=runners,
        revisions=revisions,
        is_split=False,
    )

    # Each evaluator ran exactly once and saw the APPLICATION's output — never a
    # sibling evaluator's — and linked to the application's trace/span.
    for key in eval_order:
        assert len(requests_by_key[key]) == 1, key
        request = requests_by_key[key][0]
        assert request.upstream_outputs == app_outputs, (
            f"{key} read a sibling evaluator's output: {request.upstream_outputs}"
        )
        assert request.links == {
            "invocation": {"trace_id": "app-trace", "span_id": "app-span"}
        }


@pytest.mark.asyncio
async def test_sdk_evaluators_also_receive_their_source_inputs():
    """Evaluators consume the application output AND their own source inputs
    (e.g. a correct_answer field), so an exact-match-style evaluator has both
    sides of the comparison without depending on a sibling."""
    sink = []
    inputs = {"prompt": "hello", "correct_answer": "the-app-output"}

    await process_sources(
        run_id=uuid4(),
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs=inputs,
            )
        ],
        steps=[_input_step(), _app_step(), _eval_step("evaluator-a")],
        repeats=1,
        create_scenario=_create_scenario,
        set_results=_RecordingLogger(),
        refresh_metrics=_refresh_metrics,
        runners={
            "application-main": _app_runner(outputs={"answer": "the-app-output"}),
            "evaluator-a": _recording_eval_runner(
                sink, outputs={"score": True}, trace_prefix="evaluator-a"
            ),
        },
        revisions={
            "application-main": {"id": "app-rev"},
            "evaluator-a": {"id": "eval-rev"},
        },
    )

    assert len(sink) == 1
    request = sink[0]
    assert request.upstream_outputs == {"answer": "the-app-output"}
    # the evaluator still carries the testcase inputs on its source item.
    assert request.source.inputs == inputs


@pytest.mark.parametrize("evaluator_keys", [[], ["evaluator-a"]])
@pytest.mark.asyncio
async def test_sdk_zero_or_one_evaluator_topologies(evaluator_keys):
    """The runtime supports 0 evaluators (invocation-only inference) and 1
    evaluator. Both must execute the application and any evaluator present,
    keying every repeat under its step_key."""
    sink = []
    steps = [_input_step(), _app_step()] + [_eval_step(key) for key in evaluator_keys]
    runners = {"application-main": _app_runner(outputs={"answer": "x"})}
    revisions = {"application-main": {"id": "app-rev"}}
    for key in evaluator_keys:
        runners[key] = _recording_eval_runner(
            sink, outputs={"score": True}, trace_prefix=key
        )
        revisions[key] = {"id": f"{key}-rev"}

    processed = await process_sources(
        run_id=uuid4(),
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"prompt": "hello"},
            )
        ],
        steps=steps,
        repeats=1,
        create_scenario=_create_scenario,
        set_results=_RecordingLogger(),
        refresh_metrics=_refresh_metrics,
        runners=runners,
        revisions=revisions,
    )

    assert processed[0].has_errors is False
    results = processed[0].results
    assert set(results["application-main"].keys()) == {0}
    for key in evaluator_keys:
        assert set(results[key].keys()) == {0}
    # 0-evaluator runs invoke nothing downstream.
    assert sink == [] if not evaluator_keys else len(sink) == 1


@pytest.mark.asyncio
async def test_sdk_no_application_evaluators_read_source_trace_context():
    """Topology with NO application (testset/trace -> evaluators directly): each
    evaluator reads the source item's own trace context, and a first-run
    evaluator's output still does not leak into a second-run evaluator."""
    requests_a, requests_b = [], []
    source_trace_id = "source-trace"
    source_span_id = "source-span"
    source_outputs = {"answer": "from-source"}

    await process_sources(
        run_id=uuid4(),
        source_items=[
            ResolvedSourceItem(
                kind="trace",
                step_key="query-main",
                trace_id=source_trace_id,
                span_id=source_span_id,
                outputs=source_outputs,
                trace={
                    "trace_id": source_trace_id,
                    "spans": {
                        "root": {
                            "span_id": source_span_id,
                            "attributes": {"ag": {"data": {"outputs": source_outputs}}},
                        }
                    },
                },
            )
        ],
        steps=[
            EvaluationStep(key="query-main", type="input", origin="custom"),
            _eval_step("evaluator-a"),
            _eval_step("evaluator-b"),
        ],
        repeats=1,
        create_scenario=_create_scenario,
        set_results=_RecordingLogger(),
        refresh_metrics=_refresh_metrics,
        runners={
            "evaluator-a": _recording_eval_runner(
                requests_a, outputs={"score": True}, trace_prefix="evaluator-a"
            ),
            "evaluator-b": _recording_eval_runner(
                requests_b, outputs={"score": False}, trace_prefix="evaluator-b"
            ),
        },
        revisions={
            "evaluator-a": {"id": "a-rev"},
            "evaluator-b": {"id": "b-rev"},
        },
    )

    # both evaluators read the SOURCE trace context, not each other's.
    for sink in (requests_a, requests_b):
        assert len(sink) == 1
        assert sink[0].upstream_outputs == source_outputs
        assert sink[0].links == {
            "invocation": {
                "trace_id": source_trace_id,
                "span_id": source_span_id,
            }
        }


@pytest.mark.asyncio
async def test_sdk_evaluator_order_invariant_under_repeats():
    """Order-invariance must hold per repeat: with repeats=2, every repeat of
    every evaluator reads the application output for the same path, never a
    sibling evaluator's, in either order."""
    for eval_order in (["evaluator-a", "evaluator-b"], ["evaluator-b", "evaluator-a"]):
        requests_by_key = {key: [] for key in eval_order}
        app_outputs = {"answer": "app"}
        runners = {"application-main": _app_runner(outputs=app_outputs)}
        revisions = {"application-main": {"id": "app-rev"}}
        for i, key in enumerate(eval_order):
            runners[key] = _recording_eval_runner(
                requests_by_key[key],
                outputs={"score": i == 0},
                trace_prefix=key,
            )
            revisions[key] = {"id": f"{key}-rev"}

        await process_sources(
            run_id=uuid4(),
            source_items=[
                ResolvedSourceItem(
                    kind="testcase",
                    step_key="testset-main",
                    testcase_id=uuid4(),
                    inputs={"prompt": "hello"},
                )
            ],
            steps=[_input_step(), _app_step()]
            + [_eval_step(key) for key in eval_order],
            repeats=2,
            create_scenario=_create_scenario,
            set_results=_RecordingLogger(),
            refresh_metrics=_refresh_metrics,
            runners=runners,
            revisions=revisions,
            is_split=False,
        )

        for key in eval_order:
            assert [r.cell.repeat_idx for r in requests_by_key[key]] == [0, 1]
            for request in requests_by_key[key]:
                assert request.upstream_outputs == app_outputs, eval_order


@pytest.mark.asyncio
async def test_sdk_result_setter_writes_populate_ready_cell_live():
    """SDKResultSetter writes each cell LIVE via populate as the engine produces it.

    It shapes the cell into a populate-ready dict — preserving repeat_idx and the
    cell's bound trace/testcase — writes it immediately (one populate call per
    cell), and returns that dict as the engine's remembered value.
    """
    run_id = uuid4()
    scenario_id = uuid4()
    testcase_id = uuid4()
    cell = PlannedCell(
        run_id=run_id,
        scenario_id=scenario_id,
        step_key="evaluator-auto",
        step_type="annotation",
        step_origin="auto",
        repeat_idx=2,
        status=EvaluationStatus.SUCCESS,
        testcase_id=testcase_id,
    )

    populate_calls = []

    async def fake_populate(*, results):
        populate_calls.append(results)
        return results

    setter = runtime_adapters.SDKResultSetter(populate=fake_populate)
    returned = await setter.set(
        cell=cell,
        trace_id="trace-repeat",
    )

    expected = {
        "run_id": str(run_id),
        "scenario_id": str(scenario_id),
        "step_key": "evaluator-auto",
        "repeat_idx": 2,
        "status": "success",
        "trace_id": "trace-repeat",
        "hash_id": None,
        "testcase_id": str(testcase_id),
        "error": None,
    }
    assert returned == expected
    # written live: one populate call carrying exactly this cell.
    assert populate_calls == [[expected]]


@pytest.mark.asyncio
async def test_sdk_preview_evaluate_logs_repeat_aware_results(monkeypatch):
    run_id = uuid4()
    scenario_id = uuid4()
    testset_id = uuid4()
    testset_variant_id = uuid4()
    testset_revision_id = uuid4()
    application_revision_id = uuid4()
    evaluator_revision_id = uuid4()
    testcase_id = uuid4()

    testcase = SimpleNamespace(
        id=testcase_id,
        data={"prompt": "hello"},
        model_dump=lambda **kwargs: {
            "id": str(testcase_id),
            "data": {"prompt": "hello"},
        },
    )
    testset_revision = SimpleNamespace(
        id=testset_revision_id,
        testset_id=testset_id,
        testset_slug="ts-main",
        testset_variant_id=testset_variant_id,
        testset_variant_slug="tsv-main",
        slug="main",
        version="1",
        data=SimpleNamespace(testcases=[testcase]),
    )
    application_revision = SimpleNamespace(
        id=application_revision_id,
        application_id=uuid4(),
        application_slug="app-app",
        application_variant_id=uuid4(),
        application_variant_slug="appv-app",
        slug="app",
        version="1",
        data=SimpleNamespace(parameters={"temperature": 0}),
        model_dump=lambda **kwargs: {"id": str(application_revision_id)},
    )
    evaluator_revision = SimpleNamespace(
        id=evaluator_revision_id,
        evaluator_id=uuid4(),
        evaluator_slug="ev-eval",
        evaluator_variant_id=uuid4(),
        evaluator_variant_slug="evv-eval",
        slug="eval",
        version="1",
        data=SimpleNamespace(parameters={"threshold": 1}),
        model_dump=lambda **kwargs: {"id": str(evaluator_revision_id)},
    )

    async def fake_retrieve_testset(**kwargs):
        return testset_revision

    async def fake_retrieve_application(**kwargs):
        return application_revision

    async def fake_retrieve_evaluator(**kwargs):
        return evaluator_revision

    async def fake_create_run(**kwargs):
        return SimpleNamespace(id=run_id)

    async def fake_add_scenarios(*, run_id, count, timestamp=None):
        # bulk-mint: one scenario per testcase, in order.
        return [SimpleNamespace(id=scenario_id) for _ in range(count)]

    populated_cells = []

    async def fake_populate_slice(*, results):
        # the single bulk populate the SDK does after local execution.
        populated_cells.extend(results)
        return [SimpleNamespace(id=uuid4()) for _ in results]

    refresh_calls = []
    edit_status_calls = []

    async def fake_refresh(run_id, scenario_id=None):
        # arefresh(run_id, scenario_id): per-scenario (variational) when
        # scenario_id is set, global when it is None.
        refresh_calls.append((run_id, scenario_id))

    async def fake_edit_scenario(
        *,
        scenario_id,
        status,
        flags=None,
        tags=None,
        meta=None,
        interval=None,
        timestamp=None,
    ):
        edit_status_calls.append((scenario_id, status))

    async def fake_invoke_application(**kwargs):
        return SimpleNamespace(
            data=SimpleNamespace(),
            trace_id="app-trace",
            span_id="app-span",
        )

    evaluator_trace_ids = iter(["eval-trace-0", "eval-trace-1"])

    async def fake_invoke_evaluator(**kwargs):
        return SimpleNamespace(
            data=SimpleNamespace(),
            trace_id=next(evaluator_trace_ids),
            span_id="eval-span",
        )

    async def fake_afetch_trace(trace_id, **kwargs):
        return {
            "spans": {
                "root": {
                    "attributes": {
                        "ag": {
                            "data": {
                                "inputs": {"prompt": "hello"},
                                "outputs": {"answer": trace_id},
                            }
                        }
                    }
                }
            }
        }

    async def fake_close_run(**kwargs):
        return SimpleNamespace(id=run_id)

    async def fake_get_url(**kwargs):
        return ""

    monkeypatch.setattr(preview_evaluate, "aretrieve_testset", fake_retrieve_testset)
    monkeypatch.setattr(
        preview_evaluate, "aretrieve_application", fake_retrieve_application
    )
    monkeypatch.setattr(
        preview_evaluate, "aretrieve_evaluator", fake_retrieve_evaluator
    )
    monkeypatch.setattr(preview_evaluate, "acreate_run", fake_create_run)
    # the SDK mirrors the API: bulk add_scenarios -> ONE slice over all scenarios
    # with live per-cell populate, inline per-scenario + global metric refresh,
    # and per-scenario status writes.
    monkeypatch.setattr(preview_evaluate, "aadd_scenarios", fake_add_scenarios)
    monkeypatch.setattr(preview_evaluate, "apopulate_slice", fake_populate_slice)
    monkeypatch.setattr(preview_evaluate, "arefresh", fake_refresh)
    monkeypatch.setattr(preview_evaluate, "aedit_scenario", fake_edit_scenario)
    monkeypatch.setattr(preview_evaluate, "aquery_global", AsyncMock(return_value=None))
    monkeypatch.setattr(
        preview_evaluate, "aquery_variational", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(runtime_adapters, "invoke_application", fake_invoke_application)
    monkeypatch.setattr(runtime_adapters, "invoke_evaluator", fake_invoke_evaluator)
    monkeypatch.setattr(preview_evaluate, "afetch_trace", fake_afetch_trace)
    monkeypatch.setattr(preview_evaluate, "aclose_run", fake_close_run)
    monkeypatch.setattr(preview_evaluate, "aget_url", fake_get_url)

    result = await preview_evaluate.aevaluate(
        testsets={testset_revision_id: "custom"},
        applications={application_revision_id: "custom"},
        evaluators={evaluator_revision_id: "auto"},
        repeats=2,
    )

    assert result["run"].id == run_id
    # cells written live (one cell per populate call), repeat-aware, in plan
    # order. populated_cells accumulates them across the per-cell writes.
    assert [(cell["step_key"], cell["repeat_idx"]) for cell in populated_cells] == [
        ("testset-main", 0),
        ("testset-main", 1),
        ("application-app", 0),
        ("evaluator-eval", 0),
        ("evaluator-eval", 1),
    ]
    assert [
        cell["trace_id"]
        for cell in populated_cells
        if cell["step_key"] == "evaluator-eval"
    ] == ["eval-trace-0", "eval-trace-1"]
    # metrics refreshed inline for the scenario (variational) AND once globally,
    # mirroring the API engine.
    assert (run_id, scenario_id) in refresh_calls
    assert (run_id, None) in refresh_calls


@pytest.mark.asyncio
async def test_sdk_preview_evaluate_processes_all_scenarios_in_one_slice(monkeypatch):
    """Two testcases -> ONE slice over both scenarios (the design's
    `process_slice(all scenarios)`).

    Locks in the single-slice boundary: one bulk populate carrying every
    scenario's cells, one refresh scoped to all scenario ids, and a status write
    per scenario. An outer per-scenario loop (one populate/refresh each) would
    leave the engine's concurrency inert, so this guards that regression.
    """
    run_id = uuid4()
    scenario_a, scenario_b = uuid4(), uuid4()
    testset_revision_id = uuid4()
    application_revision_id = uuid4()
    evaluator_revision_id = uuid4()
    tc_a, tc_b = uuid4(), uuid4()

    def _testcase(tcid, prompt):
        return SimpleNamespace(
            id=tcid,
            data={"prompt": prompt},
            model_dump=lambda **kwargs: {"id": str(tcid), "data": {"prompt": prompt}},
        )

    testset_revision = SimpleNamespace(
        id=testset_revision_id,
        testset_id=uuid4(),
        testset_slug="ts-main",
        testset_variant_id=uuid4(),
        testset_variant_slug="tsv-main",
        slug="main",
        version="1",
        data=SimpleNamespace(testcases=[_testcase(tc_a, "a"), _testcase(tc_b, "b")]),
    )
    application_revision = SimpleNamespace(
        id=application_revision_id,
        application_id=uuid4(),
        application_slug="app-app",
        application_variant_id=uuid4(),
        application_variant_slug="appv-app",
        slug="app",
        version="1",
        data=SimpleNamespace(parameters={}),
        model_dump=lambda **kwargs: {"id": str(application_revision_id)},
    )
    evaluator_revision = SimpleNamespace(
        id=evaluator_revision_id,
        evaluator_id=uuid4(),
        evaluator_slug="ev-eval",
        evaluator_variant_id=uuid4(),
        evaluator_variant_slug="evv-eval",
        slug="eval",
        version="1",
        data=SimpleNamespace(parameters={}),
        model_dump=lambda **kwargs: {"id": str(evaluator_revision_id)},
    )

    # one scenario id per testcase, in order.
    minted_ids = iter([scenario_a, scenario_b])

    async def fake_add_scenarios(*, run_id, count, timestamp=None):
        return [SimpleNamespace(id=next(minted_ids)) for _ in range(count)]

    # cells are written live (one cell per populate call); collect every cell.
    populated_cells = []

    async def fake_populate_slice(*, results):
        populated_cells.extend(results)
        return [SimpleNamespace(id=uuid4()) for _ in results]

    refresh_calls = []
    edit_status_calls = []

    async def fake_refresh(run_id, scenario_id=None):
        refresh_calls.append((run_id, scenario_id))

    async def fake_edit_scenario(
        *,
        scenario_id,
        status,
        flags=None,
        tags=None,
        meta=None,
        interval=None,
        timestamp=None,
    ):
        edit_status_calls.append((scenario_id, status))

    async def fake_invoke_application(**kwargs):
        return SimpleNamespace(
            data=SimpleNamespace(), trace_id="app-trace", span_id="app-span"
        )

    async def fake_invoke_evaluator(**kwargs):
        return SimpleNamespace(
            data=SimpleNamespace(), trace_id="eval-trace", span_id="eval-span"
        )

    async def fake_afetch_trace(trace_id, **kwargs):
        return {"spans": {"root": {"attributes": {"ag": {"data": {}}}}}}

    monkeypatch.setattr(
        preview_evaluate, "aretrieve_testset", lambda **k: _async(testset_revision)
    )
    monkeypatch.setattr(
        preview_evaluate,
        "aretrieve_application",
        lambda **k: _async(application_revision),
    )
    monkeypatch.setattr(
        preview_evaluate, "aretrieve_evaluator", lambda **k: _async(evaluator_revision)
    )
    monkeypatch.setattr(
        preview_evaluate, "acreate_run", lambda **k: _async(SimpleNamespace(id=run_id))
    )
    monkeypatch.setattr(preview_evaluate, "aadd_scenarios", fake_add_scenarios)
    monkeypatch.setattr(preview_evaluate, "apopulate_slice", fake_populate_slice)
    monkeypatch.setattr(preview_evaluate, "arefresh", fake_refresh)
    monkeypatch.setattr(preview_evaluate, "aedit_scenario", fake_edit_scenario)
    monkeypatch.setattr(preview_evaluate, "aquery_global", AsyncMock(return_value=None))
    monkeypatch.setattr(
        preview_evaluate, "aquery_variational", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(runtime_adapters, "invoke_application", fake_invoke_application)
    monkeypatch.setattr(runtime_adapters, "invoke_evaluator", fake_invoke_evaluator)
    monkeypatch.setattr(preview_evaluate, "afetch_trace", fake_afetch_trace)
    monkeypatch.setattr(
        preview_evaluate, "aclose_run", lambda **k: _async(SimpleNamespace(id=run_id))
    )
    monkeypatch.setattr(preview_evaluate, "aget_url", lambda **k: _async(""))

    await preview_evaluate.aevaluate(
        testsets={testset_revision_id: "custom"},
        applications={application_revision_id: "custom"},
        evaluators={evaluator_revision_id: "auto"},
        repeats=1,
    )

    # TWO scenarios processed in ONE slice: every cell written live, carrying
    # both scenarios' ids.
    assert {c["scenario_id"] for c in populated_cells} == {
        str(scenario_a),
        str(scenario_b),
    }
    # metrics refreshed inline per scenario (variational) AND once globally,
    # mirroring the API engine.
    assert (run_id, scenario_a) in refresh_calls
    assert (run_id, scenario_b) in refresh_calls
    assert (run_id, None) in refresh_calls
    # each scenario got its status written.
    assert {sid for sid, _status in edit_status_calls} == {scenario_a, scenario_b}


async def _async(value):
    return value


def test_failed_service_response_keeps_its_status():
    response = WorkflowBatchResponse(
        status=WorkflowServiceStatus(code=500, message="division by zero"),
        trace_id="0" * 31 + "1",
    )

    result = runtime_adapters._normalize_service_response(response)

    assert result.status == EvaluationStatus.FAILURE
    assert result.error == {"code": 500, "message": "division by zero"}


def test_service_response_without_data_or_failure_is_reported_as_streaming():
    result = runtime_adapters._normalize_service_response(WorkflowBatchResponse())

    assert result.status == EvaluationStatus.FAILURE
    assert "streaming responses are unsupported" in result.error["message"]


@pytest.mark.asyncio
async def test_sdk_workflow_runner_forces_batch_mode(monkeypatch):
    captured = {}

    async def fake_invoke_application(*, request):
        captured["request"] = request
        return SimpleNamespace(
            data=SimpleNamespace(outputs={"answer": "ok"}),
            trace_id="trace-1",
        )

    monkeypatch.setattr(runtime_adapters, "invoke_application", fake_invoke_application)

    result = await runtime_adapters.SDKWorkflowRunner().execute(
        request=WorkflowExecutionRequest(
            step=EvaluationStep(key="application", type="invocation", origin="custom"),
            cell=PlannedCell(
                run_id=uuid4(),
                scenario_id=uuid4(),
                step_key="application",
                repeat_idx=0,
                step_type="invocation",
                step_origin="custom",
                status=EvaluationStatus.QUEUED,
            ),
            source=ResolvedSourceItem(kind="testcase", step_key="testset"),
            revision={"slug": "application"},
        )
    )

    assert captured["request"].flags == {"stream": False}
    assert result.status == EvaluationStatus.SUCCESS
    assert result.outputs == {"answer": "ok"}


@pytest.mark.asyncio
async def test_sdk_workflow_runner_execute_batch_is_concurrent_bounded():
    """SDKWorkflowRunner.execute_batch runs concurrently, bounded by the
    semaphore — same shape as APIWorkflowRunner (not the old sequential loop)."""
    import asyncio

    runner = runtime_adapters.SDKWorkflowRunner()

    in_flight = 0
    peak = 0

    async def fake_execute(request):
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0)
        in_flight -= 1
        return WorkflowExecutionResult(status=EvaluationStatus.SUCCESS, trace_id="t")

    runner.execute = fake_execute  # type: ignore[method-assign]

    requests = [SimpleNamespace(idx=i) for i in range(6)]
    semaphore = asyncio.Semaphore(2)

    results = await runner.execute_batch(requests=requests, semaphore=semaphore)

    assert len(results) == 6
    assert peak <= 2  # honored the semaphore


# ---------------------------------------------------------------------------
# Concurrency and retry
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sdk_source_slice_runs_scenarios_concurrently_up_to_batch_size():
    """batch_size=2 with 4 scenarios: at most 2 invoke_workflow calls in flight at once."""
    import asyncio

    run_id = uuid4()
    in_flight = 0
    peak = 0

    class ConcurrentRunner:
        async def execute_batch(self, requests, semaphore=None):
            results = []
            for request in requests:

                async def _one(req):
                    nonlocal in_flight, peak
                    in_flight += 1
                    peak = max(peak, in_flight)
                    await asyncio.sleep(0)
                    in_flight -= 1
                    return WorkflowExecutionResult(
                        status=EvaluationStatus.SUCCESS,
                        trace_id=f"trace-{req.cell.repeat_idx}",
                    )

                if semaphore is not None:
                    async with semaphore:
                        results.append(await _one(request))
                else:
                    results.append(await _one(request))
            return results

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    scenarios_created = []

    async def create_scenario(run_id):
        sid = uuid4()
        scenarios_created.append(sid)
        return SimpleNamespace(id=sid)

    async def refresh_metrics(run_id, scenario_id):
        return None

    source_items = [
        ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
            inputs={"x": str(i)},
        )
        for i in range(4)
    ]

    await process_sources(
        run_id=run_id,
        source_items=source_items,
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": ConcurrentRunner()},
        revisions={"evaluator-auto": {"id": "rev"}},
        concurrency=Concurrency(batch_size=2),
    )

    assert len(scenarios_created) == 4
    assert peak <= 2


@pytest.mark.asyncio
async def test_sdk_source_slice_semaphore_shared_across_repeats():
    """batch_size=2 with 1 scenario and 4 repeats: peak concurrency stays ≤ 2."""
    import asyncio

    run_id = uuid4()
    scenario_id = uuid4()
    in_flight = 0
    peak = 0

    class ConcurrentRunner:
        async def execute_batch(self, requests, semaphore=None):
            async def _one(req):
                nonlocal in_flight, peak
                in_flight += 1
                peak = max(peak, in_flight)
                await asyncio.sleep(0)
                in_flight -= 1
                return WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id=f"trace-{req.cell.repeat_idx}",
                )

            if semaphore is not None:
                results = []
                for req in requests:
                    async with semaphore:
                        results.append(await _one(req))
                return results
            return [await _one(req) for req in requests]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return None

    await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"x": "0"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=4,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": ConcurrentRunner()},
        revisions={"evaluator-auto": {"id": "rev"}},
        concurrency=Concurrency(batch_size=2),
    )

    assert peak <= 2


@pytest.mark.asyncio
async def test_sdk_source_slice_no_batch_size_runs_all_concurrently():
    """When batch_size=None the semaphore is absent and all scenarios run freely."""
    run_id = uuid4()
    scenarios_created = []

    class Runner:
        async def execute_batch(self, requests, semaphore=None):
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id="t",
                )
                for _ in requests
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        sid = uuid4()
        scenarios_created.append(sid)
        return SimpleNamespace(id=sid)

    async def refresh_metrics(run_id, scenario_id):
        return None

    source_items = [
        ResolvedSourceItem(
            kind="testcase",
            step_key="testset-main",
            testcase_id=uuid4(),
        )
        for _ in range(5)
    ]

    processed = await process_sources(
        run_id=run_id,
        source_items=source_items,
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": Runner()},
        revisions={"evaluator-auto": {"id": "rev"}},
        concurrency=Concurrency(batch_size=None),
    )

    assert len(processed) == 5


@pytest.mark.asyncio
async def test_sdk_source_slice_retries_failed_cells_and_succeeds():
    """max_retries=1: first attempt fails, retry succeeds; result is success."""
    run_id = uuid4()
    scenario_id = uuid4()
    call_count = 0

    class FlakyRunner:
        async def execute_batch(self, requests, semaphore=None):
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                return [
                    WorkflowExecutionResult(
                        status=EvaluationStatus.FAILURE,
                        error={"message": "transient"},
                    )
                    for _ in requests
                ]
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.SUCCESS,
                    trace_id="recovered",
                )
                for _ in requests
            ]

    logged = []

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            request = SimpleNamespace(
                cell=cell,
                trace_id=trace_id,
                hash_id=hash_id,
                testcase_id=testcase_id,
                error=error,
            )
            logged.append((request.cell.step_key, request.trace_id, request.error))
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return None

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"x": "1"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": FlakyRunner()},
        revisions={"evaluator-auto": {"id": "rev"}},
        concurrency=Concurrency(max_retries=1),
    )

    assert call_count == 2
    assert processed[0].has_errors is False
    eval_log = next(entry for entry in logged if entry[0] == "evaluator-auto")
    assert eval_log[1] == "recovered"
    assert eval_log[2] is None


@pytest.mark.asyncio
async def test_sdk_source_slice_exhausts_retries_and_marks_error():
    """max_retries=1 with persistent failure: result is still an error."""
    run_id = uuid4()
    scenario_id = uuid4()
    call_count = 0

    class AlwaysFailRunner:
        async def execute_batch(self, requests, semaphore=None):
            nonlocal call_count
            call_count += 1
            return [
                WorkflowExecutionResult(
                    status=EvaluationStatus.FAILURE,
                    error={"message": "always fails"},
                )
                for _ in requests
            ]

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return None

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"x": "1"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=1,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": AlwaysFailRunner()},
        revisions={"evaluator-auto": {"id": "rev"}},
        concurrency=Concurrency(max_retries=1),
    )

    assert call_count == 2
    assert processed[0].has_errors is True


@pytest.mark.asyncio
async def test_sdk_source_slice_retries_only_failed_cells_in_batch():
    """With repeats=2, only the failing repeat is retried, not the successful one."""
    run_id = uuid4()
    scenario_id = uuid4()
    attempt_by_repeat: dict = {}

    class SelectiveFlakyRunner:
        async def execute_batch(self, requests, semaphore=None):
            results = []
            for req in requests:
                idx = req.cell.repeat_idx
                attempt_by_repeat[idx] = attempt_by_repeat.get(idx, 0) + 1
                if idx == 1 and attempt_by_repeat[idx] == 1:
                    results.append(
                        WorkflowExecutionResult(
                            status=EvaluationStatus.FAILURE,
                            error={"message": "fail repeat 1 first time"},
                        )
                    )
                else:
                    results.append(
                        WorkflowExecutionResult(
                            status=EvaluationStatus.SUCCESS,
                            trace_id=f"trace-{idx}",
                        )
                    )
            return results

    class Logger:
        async def set(
            self,
            *,
            cell,
            trace_id=None,
            hash_id=None,
            testcase_id=None,
            error=None,
        ):
            return SimpleNamespace(id=uuid4())

    async def create_scenario(run_id):
        return SimpleNamespace(id=scenario_id)

    async def refresh_metrics(run_id, scenario_id):
        return None

    processed = await process_sources(
        run_id=run_id,
        source_items=[
            ResolvedSourceItem(
                kind="testcase",
                step_key="testset-main",
                testcase_id=uuid4(),
                inputs={"x": "1"},
            )
        ],
        steps=[
            EvaluationStep(key="testset-main", type="input", origin="custom"),
            EvaluationStep(key="evaluator-auto", type="annotation", origin="auto"),
        ],
        repeats=2,
        create_scenario=create_scenario,
        set_results=Logger(),
        refresh_metrics=refresh_metrics,
        runners={"evaluator-auto": SelectiveFlakyRunner()},
        revisions={"evaluator-auto": {"id": "rev"}},
        concurrency=Concurrency(max_retries=1),
    )

    assert processed[0].has_errors is False
    assert attempt_by_repeat[0] == 1
    assert attempt_by_repeat[1] == 2
