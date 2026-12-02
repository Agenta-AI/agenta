"""The project's drives as the Settings list and the Builder's `list_drives` show them."""

from typing import Any, List
from uuid import UUID

from oss.src.core.mounts.dtos import Mount
from oss.src.core.sharing.dtos import AgentReadScope
from oss.src.core.sharing.service import get_sharing_service
from oss.src.core.shared.dtos import Reference


async def with_access_and_users(
    mounts: List[Mount],
    *,
    project_id: UUID,
    workflows_service: Any,
    read_scope: AgentReadScope,
) -> List[Mount]:
    """`mounts` with their sharing policy (`access`) and the agents in `read_scope` that
    use each one (`used_by`): one `fetch_drives_used_by` read for all of them."""
    if not mounts:
        return []
    sharing_service = get_sharing_service()
    used_by = await workflows_service.fetch_drives_used_by(
        project_id=project_id,
        slugs=[mount.slug for mount in mounts if mount.slug],
        read_scope=read_scope,
    )
    return [
        mount.model_copy(
            update={
                "access": await sharing_service.fetch_mount_policy(
                    project_id=project_id, mount_id=mount.id
                ),
                "used_by": [
                    Reference(id=agent_id)
                    for agent_id in used_by.get(mount.slug or "", [])
                ],
            }
        )
        for mount in mounts
    ]
