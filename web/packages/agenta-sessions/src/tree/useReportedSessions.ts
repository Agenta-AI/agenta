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
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>())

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
        const timer = setTimeout(() => {
            timers.current.delete(timer)
            setReported((current) => new Set([...current].filter((key) => !stopped.includes(key))))
        }, SESSION_TREE_REPORT_MS)
        timers.current.add(timer)
    }, [enabled, runningKey])

    useEffect(() => {
        const pending = timers.current
        return () => pending.forEach(clearTimeout)
    }, [])

    return reported
}
