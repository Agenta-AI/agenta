import type {OutgoingMessage} from "@agenta/chat/transcript"
import {createT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"

import type {PendingTask} from "../home/pendingTask"

const tNow = createT(chatTranscriptCatalog)

/** A message from Home that the server does not have yet, as the transcript shows it. */
export const outgoingTask = ({
    sessionId,
    task,
    onEdit,
    onRetry,
}: {
    sessionId: string
    task: PendingTask
    onEdit?: () => void
    onRetry?: () => void
}): OutgoingMessage => ({
    id: `outgoing:${sessionId}`,
    text: task.text,
    files: (task.parts ?? []).map((part) => ({
        name: part.filename || part.mediaType,
        mediaType: part.mediaType,
        src: part.url,
    })),
    // A wait that ran out is not a failure: it goes out once the checks answer.
    failure:
        task.delivery === "failed" && !task.waitedOut
            ? {
                  what: "send",
                  reason: task.failureReason ?? tNow("chat.transcript.sendFailedReason"),
                  onEdit,
                  onRetry,
              }
            : null,
})
