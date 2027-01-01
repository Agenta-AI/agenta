import {useCallback, useEffect, useState} from "react"

/** A failure the person asked to load again, and the banner it shows in. */
export type RetriedFailure =
    | {kind: "drive"}
    | {kind: "folder"; at: string}
    | {kind: "partial"; text: string}

/** How long nothing may load before the retry counts as over. */
const SETTLE_MS = 300

/** A failed query is "pending" again as its retry starts: this keeps the banner until it ends. */
export const useRetriedFailure = (run: (() => void) | undefined, fetching: boolean) => {
    const [retried, setRetried] = useState<RetriedFailure | null>(null)
    useEffect(() => {
        if (!retried || fetching) return
        const timer = setTimeout(() => setRetried(null), SETTLE_MS)
        return () => clearTimeout(timer)
    }, [retried, fetching])
    const retry = useCallback(
        (failure: RetriedFailure) => {
            setRetried(failure)
            run?.()
        },
        [run],
    )
    return {retried, retry}
}
