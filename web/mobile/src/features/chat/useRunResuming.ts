import {useState} from "react"

import {useHeldFor} from "@agenta/chat/hooks"
import type {UIMessage} from "ai"

/** How long a settled request may take to show the run it started again. */
const RESUME_WAIT_MS = 60_000

/** A request settled while the reader watched, and the run it continues has said nothing yet. */
export const useRunResuming = (waiting: boolean, messages: readonly UIMessage[]): boolean => {
    const [waited, setWaited] = useState(false)
    if (waiting && !waited) setWaited(true)
    const settled = waited && !waiting
    const gaveUp = useHeldFor(settled, RESUME_WAIT_MS)
    return settled && !gaveUp && messages.at(-1)?.parts.at(-1)?.type !== "text"
}
