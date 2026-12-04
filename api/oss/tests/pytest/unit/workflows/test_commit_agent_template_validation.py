"""A revision of an agent must parse the way the runtime parses it before every run.

A skill saved without `body` answered 200, and every later run of the agent failed with a
500: `Invalid skill configuration ... 'body' Field required`. The revision build now runs the
runtime's own `AgentTemplate.from_params` on every agent revision, whoever writes it, and
refuses with the field to correct. The agent tools are covered in
test_agent_config_handlers.py.
"""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.responses import JSONResponse

from oss.src.apis.fastapi.workflows.exceptions import handle_workflow_exceptions
from oss.src.core.applications.dtos import (
    ApplicationRevision,
    SimpleApplicationCreate,
    SimpleApplicationEdit,
)
from oss.src.core.applications.service import SimpleApplicationsService
from oss.src.core.workflows.dtos import (
    SimpleWorkflowCreate,
    SimpleWorkflowEdit,
    WorkflowRevision,
    WorkflowRevisionCommit,
)
from oss.src.core.workflows.service import (
    SimpleWorkflowsService,
    WorkflowsService,
    _reject_unrunnable_agent,
)
from oss.src.core.workflows.types import (
    AgentaToolNotAllowedError,
    InvalidAgentConfigurationError,
    InvalidAgentHarnessError,
)

AGENT_URI = "agenta:builtin:agent:v0"
SKILL = {"name": "invoice-lookup", "description": "Find invoices.", "body": "Look."}
NO_BODY = {"name": "invoice-lookup", "description": "Find invoices."}
SKILL_EMBED = {
    "@ag.embed": {"@ag.references": {"workflow": {"slug": "invoice-lookup"}}}
}
NO_BODY_ISSUE = "parameters.agent.skills[0].body is required"


def _agent(**agent):
    return {
        "uri": AGENT_URI,
        "parameters": {"agent": {"instructions": {"agents_md": "Help."}, **agent}},
    }


def _issues(data):
    with pytest.raises(InvalidAgentConfigurationError) as caught:
        _reject_unrunnable_agent(data)
    return caught.value.issues


class TestTheRuleNamesTheField:
    def test_a_skill_without_body(self):
        assert _issues(_agent(skills=[NO_BODY])) == [NO_BODY_ISSUE]

    def test_every_problem_in_the_entry_is_named(self):
        assert _issues(_agent(skills=[SKILL, {"name": "x"}])) == [
            "parameters.agent.skills[1].description is required",
            "parameters.agent.skills[1].body is required",
        ]

    def test_a_tool_is_named_without_its_union_tag(self):
        assert _issues(_agent(tools=[{"type": "builtin"}])) == [
            "parameters.agent.tools[0].name is required"
        ]

    def test_an_mcp_server(self):
        assert _issues(_agent(mcps=[{"name": "files"}])) == [
            "parameters.agent.mcps[0].connection is required"
        ]

    def test_an_entry_refused_for_its_shape_carries_the_parsers_reason(self):
        assert _issues(_agent(tools=[42])) == [
            "parameters.agent.tools[0] is invalid: Tool configuration must be a "
            "string or mapping"
        ]

    def test_a_tool_type_that_is_not_text_is_refused_not_raised(self):
        assert _issues(_agent(tools=[{"type": []}])) == [
            "parameters.agent.tools[0] is invalid: Unsupported tool configuration shape"
        ]

    def test_a_tool_type_that_is_not_text_is_not_read_as_a_gateway_slug(self):
        tool = {"type": [], "name": "tools.composio.github.GET_ISSUE.default"}
        assert _issues(_agent(tools=[tool])) == [
            "parameters.agent.tools[0] is invalid: Unsupported tool configuration shape"
        ]

    def test_an_empty_embed_does_not_skip_the_check(self):
        data = _agent(skills=[NO_BODY])
        data["parameters"]["agent"]["@ag.embed"] = {}
        assert _issues(data) == [NO_BODY_ISSUE]

    def test_a_problem_outside_the_lists_carries_the_parsers_reason(self):
        (issue,) = _issues(_agent(model="gpt-5.5"))
        assert "pre-migration flat key 'model'" in issue

    def test_the_envelope(self):
        with pytest.raises(InvalidAgentConfigurationError) as caught:
            _reject_unrunnable_agent(_agent(skills=[NO_BODY]))

        detail = caught.value.to_detail()
        assert detail["code"] == "invalid_agent_configuration"
        assert detail["retryable"] is False
        assert detail["next_step"]
        assert detail["details"] == {"issues": [NO_BODY_ISSUE]}
        # The message is for a person: the field paths stay in `details.issues`.
        assert "parameters." not in detail["message"]
        JSONResponse(detail)


class TestWhatTheRuleLeavesAlone:
    def test_an_embedded_entry_resolves_before_a_run_and_keeps_its_position(self):
        # The embed is skipped, and the entry after it is still named by its own index.
        assert _issues(_agent(skills=[SKILL_EMBED, NO_BODY])) == [
            "parameters.agent.skills[1].body is required"
        ]

    def test_a_skill_whose_body_is_a_snippet_passes(self):
        _reject_unrunnable_agent(
            _agent(skills=[{**SKILL, "body": "@{{environment.slug=prod, key=x}}"}])
        )

    def test_an_embedded_field_outside_the_lists_passes(self):
        _reject_unrunnable_agent(_agent(sandbox=SKILL_EMBED))

    @pytest.mark.parametrize(
        "data",
        [
            None,
            {},
            {"uri": AGENT_URI},
            {"uri": AGENT_URI, "parameters": {}},
            _agent(),
            _agent(skills=[SKILL], tools=[{"type": "builtin", "name": "read"}]),
            # Not an agent: the runtime never parses `parameters.agent` on it.
            {
                "uri": "agenta:builtin:chat:v0",
                "parameters": {"agent": {"skills": [NO_BODY]}},
            },
        ],
    )
    def test_a_runnable_or_non_agent_configuration_passes(self, data):
        _reject_unrunnable_agent(data)


def _service(head=None):
    dao = AsyncMock()
    dao.fetch_revision.return_value = None
    dao.fetch_variant.return_value = None
    service = WorkflowsService(workflows_dao=dao)
    if head is not None:
        service.fetch_workflow_revision = AsyncMock(return_value=head)
    return service, dao


def _commit(data, **fields):
    return WorkflowRevisionCommit(
        slug="agent-check", workflow_variant_id=uuid4(), data=data, **fields
    )


class TestEveryCommitPathRefusesBeforeTheWrite:
    @pytest.mark.asyncio
    async def test_a_full_data_commit_from_the_playground_or_the_sdk(self):
        # Both save through the commit endpoint, which routes through the checked commit.
        service, dao = _service()

        with pytest.raises(InvalidAgentConfigurationError):
            await service.commit_workflow_revision_checked(
                project_id=uuid4(),
                user_id=uuid4(),
                workflow_revision_commit=_commit(_agent(skills=[NO_BODY])),
            )

        dao.commit_revision.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_a_delta_commit_is_checked_on_its_result(self):
        head = WorkflowRevision(
            id=uuid4(), slug="head", workflow_id=uuid4(), data=_agent(skills=[])
        )
        service, dao = _service(head)

        with pytest.raises(InvalidAgentConfigurationError) as caught:
            await service.commit_workflow_revision_checked(
                project_id=uuid4(),
                user_id=uuid4(),
                workflow_revision_commit=_commit(
                    None,
                    base_revision_id=head.id,
                    delta={
                        "operations": [
                            {
                                "operation": "add_item",
                                "target": ["parameters", "agent", "skills"],
                                "value": NO_BODY,
                            }
                        ]
                    },
                ),
            )

        assert caught.value.issues == [NO_BODY_ISSUE]
        dao.commit_revision.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_the_plain_commit(self):
        # The revision create route, the application revision routes and the final commit
        # of a simple create reach the store through this method.
        service, dao = _service()

        with pytest.raises(InvalidAgentConfigurationError):
            await service.commit_workflow_revision(
                project_id=uuid4(),
                user_id=uuid4(),
                workflow_revision_commit=_commit(_agent(skills=[NO_BODY])),
            )

        dao.commit_revision.assert_not_awaited()


class TestAnAgentStoredBrokenMustBeCorrectedFirst:
    """The rule reads the result. An agent stored before it existed refuses any change that
    leaves the field as it is, and names the field, so the caller can correct it."""

    HEAD = WorkflowRevision(
        id=uuid4(), slug="head", workflow_id=uuid4(), data=_agent(skills=[NO_BODY])
    )

    def _set(self, target, value):
        return _commit(
            None,
            base_revision_id=self.HEAD.id,
            delta={
                "operations": [{"operation": "set", "target": target, "value": value}]
            },
        )

    @pytest.mark.asyncio
    async def test_an_unrelated_change_is_refused_and_names_the_stored_field(self):
        service, dao = _service(self.HEAD)

        with pytest.raises(InvalidAgentConfigurationError) as caught:
            await service.commit_workflow_revision_checked(
                project_id=uuid4(),
                user_id=uuid4(),
                workflow_revision_commit=self._set(
                    ["parameters", "agent", "instructions", "agents_md"], "Be brief."
                ),
            )

        assert caught.value.issues == [NO_BODY_ISSUE]
        dao.commit_revision.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_a_change_that_corrects_the_field_is_accepted(self):
        service, _ = _service(self.HEAD)
        service.commit_workflow_revision = AsyncMock(return_value=None)

        await service.commit_workflow_revision_checked(
            project_id=uuid4(),
            user_id=uuid4(),
            workflow_revision_commit=self._set(
                [
                    "parameters",
                    "agent",
                    {"list": "skills", "key": "invoice-lookup"},
                    "body",
                ],
                "Look.",
            ),
        )

        service.commit_workflow_revision.assert_awaited_once()


class TestSimpleCreateAndEditLeaveNothingBehind:
    """Simple create writes the artifact, the variant and a blank revision before the
    revision that carries the data. The refusal must come before the first of those."""

    @pytest.mark.asyncio
    async def test_simple_workflow_create(self):
        workflows_service = AsyncMock()

        with pytest.raises(InvalidAgentConfigurationError):
            await SimpleWorkflowsService(workflows_service=workflows_service).create(
                project_id=uuid4(),
                user_id=uuid4(),
                simple_workflow_create=SimpleWorkflowCreate(
                    slug="agent-check", data=_agent(skills=[NO_BODY])
                ),
            )

        workflows_service.create_workflow.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_idempotent_create(self):
        # The agent template loader and create_agent create through this method.
        workflows_service = AsyncMock()

        with pytest.raises(InvalidAgentConfigurationError):
            await SimpleWorkflowsService(
                workflows_service=workflows_service
            ).create_idempotent(
                project_id=uuid4(),
                user_id=uuid4(),
                namespace="ns",
                request_key="key",
                request_fingerprint="fp",
                component="agent",
                simple_workflow_create=SimpleWorkflowCreate(
                    slug="agent-check", data=_agent(skills=[NO_BODY])
                ),
            )

        workflows_service.create_workflow.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_simple_workflow_edit(self):
        workflows_service = AsyncMock()

        with pytest.raises(InvalidAgentConfigurationError):
            await SimpleWorkflowsService(workflows_service=workflows_service).edit(
                project_id=uuid4(),
                user_id=uuid4(),
                simple_workflow_edit=SimpleWorkflowEdit(
                    id=uuid4(), data=_agent(skills=[NO_BODY])
                ),
            )

        workflows_service.fetch_workflow.assert_not_awaited()
        workflows_service.edit_workflow.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_simple_application_create(self):
        applications_service = AsyncMock()

        with pytest.raises(InvalidAgentConfigurationError):
            await SimpleApplicationsService(
                applications_service=applications_service
            ).create(
                project_id=uuid4(),
                user_id=uuid4(),
                simple_application_create=SimpleApplicationCreate(
                    slug="agent-check", data=_agent(skills=[NO_BODY])
                ),
            )

        applications_service.create_application.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_simple_application_edit(self):
        applications_service = AsyncMock()

        with pytest.raises(InvalidAgentConfigurationError):
            await SimpleApplicationsService(
                applications_service=applications_service
            ).edit(
                project_id=uuid4(),
                user_id=uuid4(),
                simple_application_edit=SimpleApplicationEdit(
                    id=uuid4(), data=_agent(skills=[NO_BODY])
                ),
            )

        applications_service.fetch_application.assert_not_awaited()
        applications_service.edit_application.assert_not_awaited()


class TestTheRoutesAnswer422:
    @pytest.mark.asyncio
    async def test_with_the_envelope(self):
        @handle_workflow_exceptions()
        async def route():
            _reject_unrunnable_agent(_agent(skills=[NO_BODY]))

        with pytest.raises(HTTPException) as caught:
            await route()

        assert caught.value.status_code == 422
        assert caught.value.detail["code"] == "invalid_agent_configuration"
        assert caught.value.detail["details"]["issues"] == [NO_BODY_ISSUE]

    @pytest.mark.asyncio
    async def test_a_harness_refusal_from_a_simple_route_is_422_too(self):
        # The harness rule used to run on the checked commit only, so only the commit
        # route mapped it. It now runs on every writer.
        @handle_workflow_exceptions()
        async def route():
            _reject_unrunnable_agent(_agent(harness={"kind": "not_a_real_harness"}))

        with pytest.raises(HTTPException) as caught:
            await route()

        assert caught.value.status_code == 422
        assert caught.value.detail["code"] == "invalid_harness_kind"

    @pytest.mark.asyncio
    async def test_a_field_of_the_wrong_type_is_422_not_500(self):
        # `prompt.llm_config` as a string made the parse raise an AttributeError, which
        # the route answered with a 500.
        @handle_workflow_exceptions()
        async def route():
            _reject_unrunnable_agent(
                {"uri": AGENT_URI, "parameters": {"prompt": {"llm_config": "gpt-5.5"}}}
            )

        with pytest.raises(HTTPException) as caught:
            await route()

        assert caught.value.status_code == 422
        assert caught.value.detail["code"] == "invalid_agent_configuration"
        assert "wrong type" in caught.value.detail["details"]["issues"][0]


class TestTheTemplateIsFoundTheWayTheRuntimeFindsIt:
    """The runtime reads the bare template, or the `prompt` fallback, when the parameters
    carry no `agent` object. The rule reads the same one."""

    def test_a_bare_template(self):
        assert _issues({"uri": AGENT_URI, "parameters": {"skills": [NO_BODY]}}) == [
            "parameters.skills[0].body is required"
        ]

    def test_the_prompt_fallback(self):
        with pytest.raises(InvalidAgentConfigurationError):
            _reject_unrunnable_agent(
                {
                    "uri": AGENT_URI,
                    "parameters": {
                        "prompt": {"llm_config": {"tools": [{"type": "builtin"}]}}
                    },
                }
            )

    def test_a_bare_template_whose_only_field_is_embedded_does_not_fall_back(self):
        # The runtime resolves the embed, finds `llm`, and ignores `prompt`. The check must
        # not read the `prompt` fallback because the embed was left out.
        _reject_unrunnable_agent(
            {
                "uri": AGENT_URI,
                "parameters": {"llm": SKILL_EMBED, "prompt": {"llm_config": "gpt-5.5"}},
            }
        )

    def test_the_other_fields_of_such_a_template_are_still_checked(self):
        with pytest.raises(InvalidAgentHarnessError):
            _reject_unrunnable_agent(
                {
                    "uri": AGENT_URI,
                    "parameters": {
                        "llm": SKILL_EMBED,
                        "harness": {"kind": "not_a_real_harness"},
                        "prompt": {"llm_config": "gpt-5.5"},
                    },
                }
            )

    def test_a_runnable_prompt_fallback_passes(self):
        _reject_unrunnable_agent(
            {
                "uri": AGENT_URI,
                "parameters": {
                    "prompt": {
                        "messages": [{"role": "system", "content": "Help."}],
                        "llm_config": {"model": "gpt-5.5"},
                    }
                },
            }
        )

    @pytest.mark.parametrize(
        "agent, issue",
        [
            ({"skills": NO_BODY}, "parameters.agent.skills.body is required"),
            ({"tools": {"type": "builtin"}}, "parameters.agent.tools.name is required"),
            (
                {"mcps": {"name": "files"}},
                "parameters.agent.mcps.connection is required",
            ),
        ],
    )
    def test_a_single_entry_given_as_an_object(self, agent, issue):
        # The runtime reads a single object as a list of one.
        assert _issues(_agent(**agent)) == [issue]

    def test_a_single_valid_entry_given_as_an_object_passes(self):
        _reject_unrunnable_agent(_agent(skills=SKILL))

    @pytest.mark.parametrize(
        "instructions",
        [SKILL_EMBED, {"agents_md": SKILL_EMBED}],
    )
    def test_embedded_instructions_pass(self, instructions):
        # The embed resolves before a run, so its shape is only known then.
        _reject_unrunnable_agent(
            {"uri": AGENT_URI, "parameters": {"agent": {"instructions": instructions}}}
        )

    def test_a_defect_in_the_parser_is_not_reported_as_a_configuration_error(
        self, monkeypatch
    ):
        from oss.src.core.workflows import service as workflows_service_module

        def broken(*_, **__):
            raise TypeError("a parser defect")

        monkeypatch.setattr(
            workflows_service_module.AgentTemplate, "from_params", broken
        )
        with pytest.raises(TypeError):
            _reject_unrunnable_agent(_agent())


class TestAMetadataOnlyEditOfABrokenAgentWritesNothing:
    """A simple edit without data commits a copy of the stored data. When that copy cannot
    run, the edit is refused before the artifact write, not after it."""

    @pytest.mark.asyncio
    async def test_simple_workflow_edit(self):
        workflows_service = AsyncMock()
        workflows_service.fetch_workflow_variant.return_value.id = uuid4()
        workflows_service.fetch_workflow_revision.return_value = WorkflowRevision(
            id=uuid4(), slug="head", workflow_id=uuid4(), data=_agent(skills=[NO_BODY])
        )

        with pytest.raises(InvalidAgentConfigurationError) as caught:
            await SimpleWorkflowsService(workflows_service=workflows_service).edit(
                project_id=uuid4(),
                user_id=uuid4(),
                simple_workflow_edit=SimpleWorkflowEdit(id=uuid4(), name="Renamed"),
            )

        assert caught.value.issues == [NO_BODY_ISSUE]
        workflows_service.edit_workflow.assert_not_awaited()
        workflows_service.commit_workflow_revision.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_simple_application_edit(self):
        applications_service = AsyncMock()
        applications_service.fetch_application.return_value.id = uuid4()
        applications_service.fetch_application_variant.return_value.id = uuid4()
        applications_service.fetch_application_revision.return_value = (
            ApplicationRevision(
                id=uuid4(),
                slug="head",
                application_id=uuid4(),
                data=_agent(skills=[NO_BODY]),
            )
        )

        with pytest.raises(InvalidAgentConfigurationError):
            await SimpleApplicationsService(
                applications_service=applications_service
            ).edit(
                project_id=uuid4(),
                user_id=uuid4(),
                simple_application_edit=SimpleApplicationEdit(
                    id=uuid4(), name="Renamed"
                ),
            )

        applications_service.edit_application.assert_not_awaited()
        applications_service.commit_application_revision.assert_not_awaited()


class TestEveryRouterThatReachesTheRuleMapsIt:
    @staticmethod
    def _maps_workflow_errors(handler):
        while handler is not None:
            # `wraps` copies the name, so read the code object's own.
            if handler.__code__.co_qualname.startswith("handle_workflow_exceptions."):
                return True
            handler = getattr(handler, "__wrapped__", None)
        return False

    @pytest.mark.parametrize(
        "router, name",
        [
            ("EvaluatorsRouter", "create_evaluator_revision"),
            ("EvaluatorsRouter", "commit_evaluator_revision"),
            ("SimpleEvaluatorsRouter", "create_simple_evaluator"),
            ("SimpleEvaluatorsRouter", "edit_simple_evaluator"),
        ],
    )
    def test_the_evaluator_write_routes(self, router, name):
        from oss.src.apis.fastapi.evaluators import router as evaluators_router

        handler = getattr(getattr(evaluators_router, router), name)
        assert self._maps_workflow_errors(handler)

    def test_the_template_loader_answers_422_with_the_envelope(self):
        import json

        from oss.src.apis.fastapi.agent_templates.exceptions import (
            template_load_error_response,
        )

        with pytest.raises(InvalidAgentConfigurationError) as caught:
            _reject_unrunnable_agent(_agent(skills=[NO_BODY]))

        response = template_load_error_response(caught.value)
        assert response is not None
        assert response.status_code == 422
        body = json.loads(response.body)
        assert body["code"] == "invalid_agent_configuration"
        assert body["details"]["issues"] == [NO_BODY_ISSUE]


class TestOnlyTheBuilderListsBuilderOnlyTools:
    """Most of `ADDITIONAL_BUILDER_AGENT_TOOLS` act on other agents and on the project's
    drives. Any other agent's `agenta_tools` entry that names one of those is refused; the
    ops of the playground build kit are not."""

    TOOLS = [
        {
            "type": "agenta_tools",
            "tools": {"start_session": "ask", "write_drive": "allow"},
        }
    ]

    @pytest.mark.asyncio
    async def test_a_normal_agent_commit_is_refused(self):
        service, dao = _service()

        with pytest.raises(AgentaToolNotAllowedError) as caught:
            await service.commit_workflow_revision_checked(
                project_id=uuid4(),
                user_id=uuid4(),
                workflow_revision_commit=_commit(_agent(tools=self.TOOLS)),
            )

        assert caught.value.to_detail() == {
            "code": "agenta_tool_not_allowed",
            "message": "Only the Builder can use these Agenta tools: write_drive.",
            "retryable": False,
            "next_step": (
                "Remove the tools in `details.tools` from the `agenta_tools` entry and "
                "send the commit again."
            ),
            "details": {"field": "parameters.agent.tools", "tools": ["write_drive"]},
        }
        dao.commit_revision.assert_not_awaited()

    def test_the_builder_may_list_them(self):
        _reject_unrunnable_agent(_agent(tools=self.TOOLS), is_builder=True)

    @pytest.mark.parametrize(
        "data",
        [
            # One entry given as an object, which the runtime reads as a list of one.
            _agent(tools=TOOLS[0]),
            # A bare template: the agent's fields straight under `parameters`.
            {"uri": AGENT_URI, "parameters": {"tools": TOOLS}},
        ],
        ids=["single_object", "bare_template"],
    )
    def test_every_shape_the_runtime_reads_is_checked(self, data):
        with pytest.raises(AgentaToolNotAllowedError) as caught:
            _reject_unrunnable_agent(data)
        assert caught.value.tools == ["write_drive"]

    def test_the_build_kit_ops_pass(self):
        """Every playground agent runs `discover_tools` and `search_skills` already."""
        _reject_unrunnable_agent(
            _agent(
                tools=[
                    {
                        "type": "agenta_tools",
                        "tools": {"discover_tools": "allow", "search_skills": "allow"},
                    }
                ]
            )
        )

    def test_agenta_tools_alone_pass(self):
        _reject_unrunnable_agent(
            _agent(tools=[{"type": "agenta_tools", "tools": {"start_session": "ask"}}])
        )

    @pytest.mark.asyncio
    async def test_the_route_answers_422(self):
        @handle_workflow_exceptions()
        async def route():
            _reject_unrunnable_agent(_agent(tools=self.TOOLS))

        with pytest.raises(HTTPException) as caught:
            await route()

        assert caught.value.status_code == 422
        assert caught.value.detail["code"] == "agenta_tool_not_allowed"
