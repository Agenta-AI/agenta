import {useRouter} from "next/router"

import {DrivePageScreen} from "@/features/drives/DrivePageScreen"

export default function DrivePage() {
    const router = useRouter()
    const {workspace_id: workspaceId, project_id: projectId, drive_slug: driveSlug} = router.query
    if (
        typeof workspaceId !== "string" ||
        typeof projectId !== "string" ||
        typeof driveSlug !== "string"
    ) {
        return null
    }
    return (
        <DrivePageScreen
            key={driveSlug}
            workspaceId={workspaceId}
            projectId={projectId}
            driveSlug={driveSlug}
        />
    )
}
