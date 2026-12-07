import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import {AgentAnalyticsPageSkeleton} from "@/features/agent-pages/states/AgentAnalyticsPageSkeleton"
import {ChatLoading} from "@/features/chat/states/ChatStates"

// The builder page loads on its own: no other route pays for it.
const BuilderPage = dynamic(
    () => import("@/features/builder-page/BuilderPage").then((m) => m.BuilderPage),
    {loading: () => <ChatLoading />},
)
const BuilderAnalyticsScreen = dynamic(
    () =>
        import("@/features/builder-page/BuilderAnalyticsScreen").then(
            (m) => m.BuilderAnalyticsScreen,
        ),
    {loading: () => <AgentAnalyticsPageSkeleton />},
)

/**
 * The builder page: `/builder` is a new chat, `/builder/{chatId}` one builder chat. One page file
 * for both, so the first message moves the address without a remount. `/builder?new=agent` is a
 * new chat for a new agent ("Start from scratch"). `/builder?view=analytics` is the Builder's
 * Analytics page.
 */
export default function BuilderRoute() {
    const router = useRouter()
    const {
        workspace_id: workspaceId,
        project_id: projectId,
        chat,
        tab,
        view,
        new: create,
    } = router.query
    // `router.query` is empty on the first render of a hard load: show the loading state.
    if (typeof workspaceId !== "string" || typeof projectId !== "string") return <ChatLoading />
    const chatId = Array.isArray(chat) && typeof chat[0] === "string" ? chat[0] : null
    if (!chatId && view === "analytics")
        return <BuilderAnalyticsScreen workspaceId={workspaceId} projectId={projectId} />
    return (
        <BuilderPage
            workspaceId={workspaceId}
            projectId={projectId}
            routeChatId={chatId}
            tab={typeof tab === "string" ? tab : undefined}
            newAgent={create === "agent"}
        />
    )
}
