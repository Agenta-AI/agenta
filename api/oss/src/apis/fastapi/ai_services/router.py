from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import ValidationError

from oss.src.utils.exceptions import intercept_exceptions
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.core.access.permissions.service import check_action_access
from oss.src.core.access.permissions.types import Permission

from oss.src.core.ai_services.dtos import AIServicesUnknownToolError
from oss.src.core.ai_services.service import AIServicesService
from oss.src.apis.fastapi.ai_services.models import (
    AIServicesStatusResponse,
    ToolCallRequestModel,
    ToolCallResponseModel,
)


class AIServicesRouter:
    def __init__(
        self,
        *,
        ai_services_service: AIServicesService,
    ):
        self.service = ai_services_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/status",
            self.get_status,
            methods=["GET"],
            operation_id="ai_services_status",
            status_code=status.HTTP_200_OK,
            response_model=AIServicesStatusResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/tools/call",
            self.call_tool,
            methods=["POST"],
            operation_id="ai_services_tools_call",
            status_code=status.HTTP_200_OK,
            response_model=ToolCallResponseModel,
            response_model_exclude_none=True,
        )

    @intercept_exceptions()
    async def get_status(self) -> AIServicesStatusResponse:
        return self.service.status()

    @intercept_exceptions()
    async def call_tool(
        self,
        request: Request,
        *,
        tool_call: ToolCallRequestModel,
    ) -> ToolCallResponseModel:
        # A tool rewrites prompts, so calling one needs the right to edit workflows.
        if not await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,
        ):
            raise HTTPException(
                status_code=FORBIDDEN_EXCEPTION.status_code,
                detail=FORBIDDEN_EXCEPTION.detail,
            )

        if not self.service.enabled:
            raise HTTPException(status_code=503, detail="AI services are disabled")

        try:
            return await self.service.call_tool(
                name=tool_call.name,
                arguments=tool_call.arguments,
            )
        except AIServicesUnknownToolError as e:
            raise HTTPException(status_code=400, detail=e.message) from e
        except ValidationError as e:
            raise HTTPException(status_code=400, detail=e.errors()) from e
