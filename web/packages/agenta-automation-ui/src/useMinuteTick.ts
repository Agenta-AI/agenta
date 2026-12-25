import {useEffect, useState} from "react"

/** Renders again each minute, so "next in 14h" stays true while a view is open. */
export const useMinuteTick = (): number => {
    const [tick, setTick] = useState(0)
    useEffect(() => {
        const id = setInterval(() => setTick((count) => count + 1), 60_000)
        return () => clearInterval(id)
    }, [])
    return tick
}
