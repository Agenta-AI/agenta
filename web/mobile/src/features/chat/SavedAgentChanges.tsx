import {useMemo, useState} from "react"

import {
    AgentChanges,
    useTranscriptHost,
    type AgentChangeActions,
    type ChangeVersionRef,
} from "@agenta/chat/transcript"
import {agentVersionHistoryView} from "@agenta/playground-ui/agent-version-history"
import {useViewOpener, viewRequest} from "@agenta/ui/view-stack"

import {useOpenAgent} from "../builder-page/openAgent"

// Sent and saved as the person's message, and read by the model: never translated.
const TRY_AGAIN_MESSAGE = "Read the agent again and propose the same change on its latest version."

/** What a turn changed on agents. Review opens the version history, where a version can be undone. */
export const SavedAgentChanges = ({
    parts,
    finished,
    latest,
}: {
    parts: readonly unknown[]
    finished: boolean
    /** Only the last turn offers "Try again": a later turn may have recovered. */
    latest: boolean
}) => {
    const {onReply} = useTranscriptHost()
    // One message per click: the card stops offering it once sent.
    const [retried, setRetried] = useState(false)
    const {open: openView, dialog} = useViewOpener()
    // The Builder page opens the version history in the agent's tab of its pane.
    const openAgent = useOpenAgent()
    const actions = useMemo<AgentChangeActions>(
        () => ({
            onView: (version: ChangeVersionRef) => {
                const history = viewRequest(
                    agentVersionHistoryView,
                    {workflowId: version.workflowId, versionId: version.revisionId},
                    {kind: "project"},
                )
                const inAgentPane = openAgent?.(
                    {id: version.workflowId, name: version.name ?? ""},
                    history,
                )
                if (!inAgentPane) void openView(history.view, history.params, history.target)
            },
            onTryAgain:
                latest && finished && onReply && !retried
                    ? () => {
                          setRetried(true)
                          onReply(TRY_AGAIN_MESSAGE)
                      }
                    : undefined,
            onOpenAgent: openAgent ? (agent) => void openAgent(agent) : undefined,
        }),
        [onReply, latest, finished, retried, openView, openAgent],
    )
    return (
        <>
            <AgentChanges parts={parts} actions={actions} finished={finished} />
            {dialog}
        </>
    )
}
