import {useContext, useMemo, useState} from "react"

import {
    ChangeResultRows,
    type ChangeResultActions,
    type ChangeVersionRef,
} from "@agenta/chat/components"
import {
    openAgentVersionHistoryAtom,
    selectAgentVersionAtom,
} from "@agenta/playground-ui/agent-version-history/store"
import {useSetAtom} from "jotai"

import {useNextStepsActions} from "../builder-page/nextSteps"

import {ChangeResultHostContext} from "./changeResultHost"

// Sent and saved as the person's message, and read by the model: never translated.
const TRY_AGAIN_MESSAGE = "Read the agent again and propose the same change on its latest version."

/**
 * The results of one turn's change calls, with the /m actions. A saved change is a pill the
 * answer names (the turn's `ResultMentionsProvider`); any other state keeps its line.
 * The /m actions: View opens the
 * version history on the saved version; Revert opens it on the version before, whose own
 * "Revert to vN" asks first (the production revert); Try again asks the builder to read the
 * agent again. The history drawer is the one the page header mounts for its agent.
 */
export const ChangeResults = ({
    parts,
    finished,
    latest,
}: {
    parts: readonly unknown[] | undefined
    finished: boolean
    /** The last turn: only its conflict offers "Try again" (a later turn may have recovered). */
    latest: boolean
}) => {
    const {readOnly, send} = useContext(ChangeResultHostContext)
    // One message per click: the row stops offering it once sent.
    const [retried, setRetried] = useState(false)
    const openHistory = useSetAtom(openAgentVersionHistoryAtom)
    const selectVersion = useSetAtom(selectAgentVersionAtom)
    // A builder chat shows the agent in its side pane; the version history lives in that pane.
    const pane = useNextStepsActions()
    const actions = useMemo<ChangeResultActions>(() => {
        const showVersion = (version: ChangeVersionRef) => {
            const open = () => {
                selectVersion({workflowId: version.workflowId, revisionId: version.revisionId})
                openHistory(version.workflowId)
            }
            // The history drawer is the pane's: nothing opens when the pane keeps its tab.
            const shown = pane?.openAgent({id: version.workflowId, name: version.name ?? ""})
            if (shown) void shown.then((ok) => ok && open())
            else open()
        }
        return {
            onView: showVersion,
            onRevert: readOnly ? undefined : showVersion,
            // Only once the last turn is over: while it runs, the builder may still recover.
            onTryAgain:
                latest && finished && send && !retried
                    ? () => {
                          setRetried(true)
                          send(TRY_AGAIN_MESSAGE)
                      }
                    : undefined,
            onOpenAgent: pane?.openAgent,
        }
    }, [readOnly, send, latest, finished, retried, openHistory, selectVersion, pane])
    return <ChangeResultRows parts={parts} actions={actions} finished={finished} pills />
}
