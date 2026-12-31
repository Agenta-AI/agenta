import type {OutgoingMessage} from "@agenta/chat/transcript"
import type {FileUIPart} from "ai"

/** A message that has no turn yet, as the transcript shows it. */
export const outgoingMessage = ({
    parts = [],
    ...message
}: Omit<OutgoingMessage, "files"> & {parts?: FileUIPart[]}): OutgoingMessage => ({
    ...message,
    files: parts.map((part) => ({
        name: part.filename || part.mediaType,
        mediaType: part.mediaType,
        src: part.url,
    })),
})
