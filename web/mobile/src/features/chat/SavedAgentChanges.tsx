import {useMemo, useState} from "react"

import {
    AgentChanges,
    useTranscriptHost,
    type AgentChangeActions,
    type ChangeVersionRef,
} from "@agenta/chat/transcript"
import {
    openAgentVersionHistoryAtom,
    selectAgentVersionAtom,
} from "@agenta/playground-ui/agent-version-history/store"
import {useSetAtom} from "jotai"

import {useNextStepsActions} from "../builder-page/nextSteps"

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
    const openHistory = useSetAtom(openAgentVersionHistoryAtom)
    const selectVersion = useSetAtom(selectAgentVersionAtom)
    // A builder chat shows the agent in its side pane; the version history lives in that pane.
    const pane = useNextStepsActions()
    const actions = useMemo<AgentChangeActions>(
        () => ({
            onView: (version: ChangeVersionRef) => {
                const open = () => {
                    selectVersion({workflowId: version.workflowId, revisionId: version.revisionId})
                    openHistory(version.workflowId)
                }
                // Nothing opens when the pane keeps its tab.
                const shown = pane?.openAgent({id: version.workflowId, name: version.name ?? ""})
                if (shown) void shown.then((ok) => ok && open())
                else open()
            },
            onTryAgain:
                latest && finished && onReply && !retried
                    ? () => {
                          setRetried(true)
                          onReply(TRY_AGAIN_MESSAGE)
                      }
                    : undefined,
            onOpenAgent: pane?.openAgent,
        }),
        [onReply, latest, finished, retried, openHistory, selectVersion, pane],
    )
    return <AgentChanges parts={parts} actions={actions} finished={finished} />
}
