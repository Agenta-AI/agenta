import {useEffect, useState} from "react"

/**
 * Auto-save leaves the agent's draft dirty until the save lands. A draft counts as "has changes"
 * only when it stays dirty for longer than a save takes, so a save in flight flashes nothing.
 */
export const DIRTY_NOTICE_DELAY_MS = 1500

/** True once `value` has stayed true for `ms`; false at once when it turns false. */
export const useHeldTrue = (value: boolean, ms: number): boolean => {
    const [held, setHeld] = useState(false)
    useEffect(() => {
        if (!value) {
            setHeld(false)
            return
        }
        const timer = setTimeout(() => setHeld(true), ms)
        return () => clearTimeout(timer)
    }, [value, ms])
    return value && held
}
