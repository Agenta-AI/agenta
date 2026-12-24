from typing import Any, Dict, Optional

from pydantic import BaseModel, Field

import agenta as ag
from agenta.sdk.engines.running.handlers import completion_v0
from agenta.sdk.types import PromptTemplate

from oss.src import forward_user_runs_enabled


class CompletionConfig(BaseModel):
    prompt: PromptTemplate = Field(
        default=PromptTemplate(
            system_prompt="You are an expert in geography",
            user_prompt="What is the capital of {{country}}?",
        )
    )


async def _completion(
    inputs: Dict[str, Any],
    parameters: Optional[Dict] = None,
):
    config = CompletionConfig(**(parameters or {}))

    return await completion_v0(
        parameters=config.model_dump(mode="json", exclude_none=True),
        inputs=inputs,
    )


def create_completion_app():
    app = ag.create_app(forward_user_runs=forward_user_runs_enabled())
    routed = ag.workflow(uri="agenta:builtin:completion:v0")(_completion)
    ag.route("/", app=app)(routed)
    return app


completion_v0_app = create_completion_app()
