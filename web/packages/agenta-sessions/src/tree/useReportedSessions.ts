import {useEffect, useRef, useState} from "react"

/** How long a child that just stopped keeps its "reported back" pulse. */
export const SESSION_TREE_REPORT_MS = 2400

/**
 * The sessions that stopped running a moment ago: each stays in the set for one report pulse.
 * `runningIds` is the list's running sessions now; the hook compares it with the read before.
 */
export const useReportedSessions = (
    runningIds: readonly string[],
    enabled = true,
): ReadonlySet<string> => {
    const runningKey = enabled ? [...runningIds].sort().join(",") : ""
    const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set())
    const previous = useRef<ReadonlySet<string> | null>(null)
    // One timer per session: a later stop replaces the earlier one, so it cannot cut the new pulse.
    const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())

    useEffect(() => {
        // Off is not "everything stopped": the next read starts fresh.
        if (!enabled) {
            previous.current = null
            return
        }
        const now = new Set(runningKey ? runningKey.split(",") : [])
        const before = previous.current
        previous.current = now
        if (!before) return
        const stopped = [...before].filter((key) => !now.has(key))
        if (stopped.length === 0) return
        setReported((current) => new Set([...current, ...stopped]))
        for (const key of stopped) {
            clearTimeout(timers.current.get(key))
            timers.current.set(
                key,
                setTimeout(() => {
                    timers.current.delete(key)
                    setReported((current) => new Set([...current].filter((id) => id !== key)))
                }, SESSION_TREE_REPORT_MS),
            )
        }
    }, [enabled, runningKey])

    useEffect(() => {
        const pending = timers.current
        return () => pending.forEach(clearTimeout)
    }, [])

    return reported
}
