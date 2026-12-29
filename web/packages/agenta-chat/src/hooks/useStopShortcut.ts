import {useEffect, type RefObject} from "react"

import {isOnScreen, isOverlayOpen} from "@agenta/shared/utils"

/**
 * Escape stops the run while it streams. Two conversations can be on screen, so `owns` says
 * whether the one under `rootRef` holds the key; omitted, a conversation on screen holds it.
 */
export const useStopShortcut = ({
    rootRef,
    streaming,
    onStop,
    owns,
}: {
    rootRef: RefObject<HTMLElement | null>
    streaming: boolean
    onStop?: () => void
    owns?: (root: Element) => boolean
}) => {
    useEffect(() => {
        if (!streaming || !onStop) return
        const stopOnEscape = (event: KeyboardEvent) => {
            if (event.defaultPrevented || isOverlayOpen()) return
            if (event.key !== "Escape" || event.isComposing) return
            const root = rootRef.current
            if (!root || !isOnScreen(root) || (owns && !owns(root))) return
            event.preventDefault()
            onStop()
        }
        document.addEventListener("keydown", stopOnEscape)
        return () => document.removeEventListener("keydown", stopOnEscape)
    }, [rootRef, onStop, owns, streaming])
}
