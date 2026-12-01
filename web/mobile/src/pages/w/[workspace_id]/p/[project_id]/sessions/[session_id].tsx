import {useRouter} from "next/router"

import {ChatScreen} from "@/features/chat/ChatScreen"

export default function SessionPage() {
    const router = useRouter()
    const {
        workspace_id: workspaceId,
        project_id: projectId,
        session_id: sessionId,
        agent,
    } = router.query
    if (
        typeof workspaceId !== "string" ||
        typeof projectId !== "string" ||
        typeof sessionId !== "string"
    ) {
        return null
    }
    // NO `key={sessionId}`: it would remount AppShell (nav rail, split, files pane) on every switch.
    // Per-session state is already keyed by sessionId or re-derives in render.
    return (
        <ChatScreen
            sessionId={sessionId}
            projectId={projectId}
            workspaceId={workspaceId}
            // A session Home just minted has no turns to name its agent — the link carries it.
            agentId={typeof agent === "string" && agent ? agent : undefined}
        />
    )
}
