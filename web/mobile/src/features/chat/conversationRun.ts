import {IDLE_RUN, type ConversationRun} from "@agenta/chat/model"
import {createT} from "@agenta/i18n"
import chatMobileLiveCatalog from "@agenta/i18n/catalogs/chat.mobileLive"

import type {StopFailure} from "./useStopRun"

const tNow = createT(chatMobileLiveCatalog)

export interface ConversationFacts {
    /** What a message from Home waits for before it can leave. */
    heldBy: "model_setup" | "model_check" | null
    /** A message from Home is about to leave; no run knows of it yet. */
    leaving: boolean
    stopping: boolean
    /** A message the reader sent ends the run; the server has not started it yet. */
    steering: boolean
    stopFailure: StopFailure | null
    onRetryStop: () => void
    connectionLost: boolean
    /** The run is parked on the reader. */
    waiting: boolean
    /** A run works, here or elsewhere. */
    working: boolean
    /** The server has not answered yet whether a run goes on. */
    checking: boolean
    /** This client started it or streams it. */
    here: boolean
}

/** The one reading of what the conversation's last run does; the first that applies wins. */
export const conversationRun = ({
    heldBy,
    leaving,
    stopping,
    steering,
    stopFailure,
    onRetryStop,
    connectionLost,
    waiting,
    working,
    checking,
    here,
}: ConversationFacts): ConversationRun => {
    if (heldBy) return {kind: "held", wait: {on: heldBy}}
    if (leaving) return {kind: "running", elsewhere: false}
    if (stopping) return {kind: "stopping"}
    if (steering && working) return {kind: "stopping", forMessage: true}
    if (connectionLost) return {kind: "reconnecting", running: working || waiting}
    if (waiting) return {kind: "waiting"}
    if (!working) return checking ? {kind: "checking"} : IDLE_RUN
    if (stopFailure)
        return {
            kind: "stop_failed",
            failure:
                stopFailure === "newer_run"
                    ? {
                          what: "stop",
                          reason: {
                              text: tNow("chat.mobileLive.stopNewerRun"),
                              brief: tNow("chat.mobileLive.stopNewerRunBrief"),
                          },
                      }
                    : {
                          what: "stop",
                          reason: {
                              text: tNow("chat.mobileLive.stopUnanswered"),
                              brief: tNow("chat.mobileLive.stopUnansweredBrief"),
                          },
                          onRetry: onRetryStop,
                      },
        }
    return {kind: "running", elsewhere: !here}
}

interface RunningRead {
    running: boolean
    /** When the read answered; 0 before its first answer. */
    readAt: number
}

/** The session list can miss a run the session's own row already knows: the newer read decides. */
export const runningByNewerRead = ({list, row}: {list: RunningRead; row: RunningRead}): boolean =>
    row.readAt > list.readAt ? row.running : list.running
