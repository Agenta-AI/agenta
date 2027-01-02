import {useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState} from "react"

import {isOverlayOpen} from "@agenta/shared/utils"
import {flushSync} from "react-dom"

/**
 * What stands at the foot of the chat.
 * - `both`: the stack above the composer. A wide window, or no request that this reader can answer.
 * - `dock`: a phone, and the request has the composer's place.
 * - `reply`: a phone, and the composer is back with the stack folded to one line on it.
 */
export type DockFootPlace = "both" | "dock" | "reply"

export type DockFootEvent =
    /** No request waits in front for this reader. */
    | {type: "none"}
    /** Another request came to the front; `typing`: the user is busy in the composer. */
    | {type: "waits"; typing: boolean}
    | {type: "show"}
    | {type: "reply"}

export const nextDockFoot = (place: DockFootPlace, event: DockFootEvent): DockFootPlace => {
    switch (event.type) {
        case "none":
            return "both"
        case "waits":
            return event.typing && place !== "dock" ? "reply" : "dock"
        case "show":
            return place === "both" ? "both" : "dock"
        case "reply":
            return place === "both" ? "both" : "reply"
    }
}

/** The request in front that this reader can answer; `raised`: the user brought it there. */
export interface WaitingDock {
    key: string
    raised: boolean
}

export interface DockFoot {
    place: DockFootPlace
    /** The stack says which request waits in front. */
    onWaiting: (waiting: WaitingDock | null) => void
    /** The docks take the foot again; a draft stays in the composer. */
    show: () => void
    /** The composer comes back with the focus. Call it from the press itself. */
    reply: () => void
    /** The same for text or a file that code put into the hidden composer. */
    bringBack: () => void
}

/** Gives the foot of a phone chat to the waiting request or to the composer, never to both. */
export const useDockFoot = ({
    enabled,
    isTyping,
    focusComposer,
}: {
    /** A phone with a composer that this reader can use. */
    enabled: boolean
    /** Read when a request arrives: the user is busy in the composer, so it must stay. */
    isTyping: () => boolean
    focusComposer: () => void
}): DockFoot => {
    const [place, dispatch] = useReducer(nextDockFoot, "both")
    const [waiting, onWaiting] = useState<WaitingDock | null>(null)
    const host = useRef({isTyping, focusComposer})
    host.current = {isTyping, focusComposer}

    // Before paint, so the composer never shows for a frame under a request that replaces it.
    useLayoutEffect(() => {
        dispatch(
            enabled && waiting
                ? {type: "waits", typing: !waiting.raised && host.current.isTyping()}
                : {type: "none"},
        )
    }, [enabled, waiting])

    // The composer that comes back takes the focus, but never from under a dialog.
    const was = useRef(place)
    useLayoutEffect(() => {
        const back = was.current === "dock" && place === "reply"
        was.current = place
        if (back && !isOverlayOpen()) host.current.focusComposer()
    }, [place])

    const show = useCallback(() => dispatch({type: "show"}), [])
    const bringBack = useCallback(() => dispatch({type: "reply"}), [])
    const reply = useCallback(() => {
        // In the press: a phone opens its keyboard only for a focus that the press itself gives.
        flushSync(() => dispatch({type: "reply"}))
        host.current.focusComposer()
    }, [])
    return useMemo(
        () => ({place, onWaiting, show, reply, bringBack}),
        [place, show, reply, bringBack],
    )
}
