import {useAtom} from "jotai"
import dynamic from "next/dynamic"

import {agentExportRequestAtom} from "./agentExportState"

// Loaded on first open: the modal and its tree stay out of the app shell.
const AgentExportModal = dynamic(
    () => import("./AgentExportModal").then((module) => module.AgentExportModal),
    {ssr: false},
)

/**
 * The one Export agent modal of the app, for whichever agent `agentExportRequestAtom` names. The
 * overview title, the roster's row menu and the session header open it.
 */
export const AgentExportHost = () => {
    const [request, setRequest] = useAtom(agentExportRequestAtom)
    if (!request) return null
    return (
        <AgentExportModal
            key={request.agentId}
            request={request}
            // Only this request: a late close from a dismissed dialog must not close a newer one.
            onClose={() => setRequest((current) => (current === request ? null : current))}
        />
    )
}
