import {useSyncExternalStore} from "react"

/** Below 640px (breakpoint-sm) every dock takes the phone layout; a 700px window keeps desktop. */
export const DOCK_PHONE_QUERY = "(max-width: 639.98px)"

const list = () =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia(DOCK_PHONE_QUERY) : null

const subscribe = (onChange: () => void) => {
    const media = list()
    media?.addEventListener("change", onChange)
    return () => media?.removeEventListener("change", onChange)
}

/** True when a dock draws its phone layout. False while the page hydrates, as on the server. */
export const useDockPhone = (): boolean =>
    useSyncExternalStore(
        subscribe,
        () => list()?.matches ?? false,
        () => false,
    )
