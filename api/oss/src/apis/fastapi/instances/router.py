from fastapi import APIRouter, Request

from oss.src.apis.fastapi.instances.models import InstanceOperationsResponse

router = APIRouter()


@router.get("/operations", operation_id="fetch_instance_operations")
async def fetch_instance_operations(request: Request) -> InstanceOperationsResponse:
    """List public operations on this deployment, independent of the caller's permissions."""
    return request.app.state.instance_operations
