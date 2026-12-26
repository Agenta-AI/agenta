import {useSyncExternalStore} from "react"

/** Below this height the pages and the sessions do not fit one above the other. */
const QUERY = "(max-height: 559px)"

const subscribe = (onChange: () => void) => {
    const query = window.matchMedia(QUERY)
    query.addEventListener("change", onChange)
    return () => query.removeEventListener("change", onChange)
}

export const useShortWindow = () =>
    useSyncExternalStore(
        subscribe,
        () => window.matchMedia(QUERY).matches,
        () => false,
    )
