import {useState} from "react"

import {useHeldFor} from "@agenta/chat/hooks"

/** How long a settled request may take to show what its run does next. */
const RESUME_WAIT_MS = 60_000

/** A request settled while the reader watched: its run may go on, whatever it has said so far. */
export const useRunResuming = (waiting: boolean): boolean => {
    const [waited, setWaited] = useState(false)
    if (waiting && !waited) setWaited(true)
    const settled = waited && !waiting
    const waitedEnough = useHeldFor(settled, RESUME_WAIT_MS)
    return settled && !waitedEnough
}
