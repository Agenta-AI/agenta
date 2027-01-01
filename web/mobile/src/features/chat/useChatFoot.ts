import {useCallback, useEffect, useRef, type ComponentProps, type RefObject} from "react"

import {useDockFoot} from "@agenta/chat/dock"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {isOverlayOpen} from "@agenta/shared/utils"
import {useIsPhone} from "@agenta/ui/phone"

/** A menu of the composer is open, or it records. */
const ACTIVE_COMPOSER = ".ag-composer-shell[data-active='true']"

/** From a press to the blur that it causes; on touch the blur comes after the finger is up. */
const PRESS_MS = 600

/**
 * The foot of a phone chat: the waiting request, or the composer with the docks folded to a line.
 * The composer stays while the user is busy in it, and a hidden one comes back for whatever is
 * written into it.
 */
export const useChatFoot = ({
    hasComposer,
    composerRef,
    stagedCount,
    editing,
}: {
    /** This reader has a composer here. */
    hasComposer: boolean
    composerRef: RefObject<RichChatInputHandle | null>
    /** Files and quotes in the composer. */
    stagedCount: number
    /** The composer holds a queued message that the user edits. */
    editing: boolean
}) => {
    const phone = useIsPhone()
    const boxRef = useRef<HTMLDivElement>(null)
    /** Its focus came from the app, or its message is sent: nobody types in it. */
    const atRestRef = useRef(false)
    /** When the composer was last pressed: a focus that leaves it in that press went to one of its parts. */
    const pressedAtRef = useRef(-PRESS_MS)
    const draftRef = useRef("")

    const inUse = () => {
        if (editing) return true
        // A dock with the focus keeps its place, whatever the composer holds.
        if (document.activeElement?.closest("[data-dock-surface]")) return false
        if (stagedCount > 0 || composerRef.current?.getMarkdown().trim()) return true
        const box = boxRef.current
        if (box?.querySelector(ACTIVE_COMPOSER)) return true
        return !atRestRef.current && Boolean(box?.contains(document.activeElement))
    }
    const foot = useDockFoot({
        enabled: phone && hasComposer,
        isTyping: inUse,
        focusComposer: () => composerRef.current?.focus(),
    })
    const {bringBack} = foot
    const latest = useRef({foot, inUse})
    latest.current = {foot, inUse}

    useEffect(() => {
        if (stagedCount > 0) bringBack()
    }, [stagedCount, bringBack])

    /** The editor reports every update, also one that leaves the text as it was. */
    const onDraft = (text: string) => {
        const changed = text !== draftRef.current
        draftRef.current = text
        if (changed && text.trim()) bringBack()
    }

    const rest = useCallback(() => {
        atRestRef.current = true
    }, [])
    /** A focus that the app gives: it does not hold back a request that comes after it. */
    const focusAtRest = useCallback(() => {
        if (boxRef.current?.contains(document.activeElement)) return
        rest()
        composerRef.current?.focus()
    }, [composerRef, rest])

    const box: ComponentProps<"div"> = {
        ref: boxRef,
        onPointerDownCapture: () => {
            atRestRef.current = false
            pressedAtRef.current = performance.now()
        },
        onKeyDownCapture: () => {
            atRestRef.current = false
        },
        // An empty composer that the user leaves gives its place back to the request.
        onBlur: () => {
            if (performance.now() - pressedAtRef.current < PRESS_MS) return
            requestAnimationFrame(() => {
                const now = latest.current
                if (now.foot.place !== "reply") return
                if (!now.inUse() && !isOverlayOpen()) now.foot.show()
            })
        },
    }

    return {foot, box, onDraft, rest, focusAtRest}
}
