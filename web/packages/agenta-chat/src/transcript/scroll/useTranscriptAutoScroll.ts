import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react"

import {useReducedMotion} from "motion/react"

import {SCROLL_FADE_TOP_PX, clippedEdges, scrollEdgeMask} from "../../assets"

import {ANSWER_ATTR} from "./attributes"
import {glidePlan} from "./glidePlan"
import {readTranscriptPosition, writeTranscriptPosition} from "./transcriptPosition"

/** This close to the end counts as being there. */
export const AT_END_PX = 24

/** Past this, the last turn's 24px slot is out of view. */
const SLOT_HIDDEN_PX = 40

/** Space above an answer the transcript opens at: clear of the top fade. */
const ANCHOR_GAP_PX = SCROLL_FADE_TOP_PX + 8

/** The kept position to put back, or null when the session opens at its latest message. */
const savedScrollTop = (sessionId: string | undefined): number | null =>
    sessionId ? (readTranscriptPosition(sessionId)?.scrollTop ?? null) : null

/** Content with nothing in it yet: the transcript is still loading. */
const isEmptyContent = (content: unknown) => Array.isArray(content) && content.length === 0

/** The longest motion of something that opens or closes, and a frame more. */
const PRESS_SETTLES_MS = 400

/** A press that opens or closes something in the transcript. */
interface Press {
    kind: "opens" | "closes"
    /** The reader was at the end when they pressed. */
    wasFollowing: boolean
    timer: ReturnType<typeof setTimeout>
}

/** What a press does to the height; null for a press that only opens a popover or does neither. */
const pressKind = (target: EventTarget | null): Press["kind"] | null => {
    const toggle =
        target instanceof Element ? target.closest("[aria-expanded]:not([aria-haspopup])") : null
    if (!toggle) return null
    return toggle.getAttribute("aria-expanded") === "true" ? "closes" : "opens"
}

/** Keys that scroll the transcript; one is the reader taking over. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "])

const endOf = (el: HTMLElement) => el.scrollHeight - el.clientHeight

/**
 * Keeps the transcript at its end while the reader is there. Moving up leaves the end, and only
 * reaching it again follows again; a layout change is never read as the reader moving.
 * What the reader opens by a click grows in place. With a `sessionId`, a remount puts the
 * position back (design D6).
 */
export const useTranscriptAutoScroll = ({
    content,
    sessionId,
    live,
    openAt = "latest",
}: {
    content: unknown
    sessionId?: string
    /** A run is going. Until the first one, late parts of the history land without a glide. */
    live: boolean
    /** "answer": open at the top of the last answer (a finished run is read from its start). */
    openAt?: "latest" | "answer"
}) => {
    const ref = useRef<HTMLDivElement | null>(null)
    const followingRef = useRef(true)
    /** Held at the top of the last answer until the reader scrolls. */
    const atAnswerRef = useRef(openAt === "answer")
    /** Held while what the reader pressed still moves: what opens must not move the transcript. */
    const pressRef = useRef<Press | null>(null)
    /** The last geometry and position, to tell the reader's move from a layout's. */
    const lastRef = useRef({top: 0, scrollHeight: 0, width: 0, height: 0})
    const [showJump, setShowJump] = useState(false)
    // The scroller's edge fades, from the same measurements: they are its scroll state, not a
    // decoration, so the first message is never dimmed while the transcript sits at its top.
    const [edgeMask, setEdgeMask] = useState("none")
    // Native smooth scroll does not follow the reduced-motion setting by itself.
    const reduced = Boolean(useReducedMotion())
    const reducedRef = useRef(reduced)
    reducedRef.current = reduced
    // The first pin of a session lands instantly; later appends of a live run glide.
    const pinnedRef = useRef(false)
    const seenLiveRef = useRef(false)
    const glidingRef = useRef(false)
    // A long jump landed short, and its glide still runs: the landing's scrollend is not the end.
    const landedRef = useRef(false)
    // A position kept from an earlier mount of this session, waiting for the transcript to load.
    const restoreRef = useRef(savedScrollTop(sessionId))
    const contentRef = useRef(content)
    contentRef.current = content
    // The scroller mounts with the first turn; the observers and listeners are set once for it,
    // not again at each streamed word.
    const hasContent = !isEmptyContent(content)
    const sessionRef = useRef(sessionId)

    const scrollTo = useCallback((el: HTMLDivElement, top: number, smooth: boolean) => {
        const plan = glidePlan({
            from: el.scrollTop,
            to: top,
            viewport: el.clientHeight,
            smooth: smooth && pinnedRef.current && !reducedRef.current,
        })
        pinnedRef.current = true
        glidingRef.current = plan.glide !== null
        landedRef.current = plan.land !== null && plan.glide !== null
        if (plan.land !== null) el.scrollTop = plan.land
        if (plan.glide !== null) el.scrollTo({top: plan.glide, behavior: "smooth"})
    }, [])

    const measure = useCallback((el: HTMLDivElement) => {
        // A pane hidden behind the config split measures 0 everywhere; that is not the reader moving.
        if (el.clientHeight === 0) return
        const gap = endOf(el) - el.scrollTop
        if (gap <= 2) glidingRef.current = false
        lastRef.current = {
            top: el.scrollTop,
            scrollHeight: el.scrollHeight,
            width: el.clientWidth,
            height: el.clientHeight,
        }
        const next = gap > SLOT_HIDDEN_PX && !glidingRef.current && !atAnswerRef.current
        setShowJump((prev) => (prev === next ? prev : next))
        const edges = clippedEdges(el)
        const mask = scrollEdgeMask(edges.top, edges.bottom)
        setEdgeMask((prev) => (prev === mask ? prev : mask))
        // Kept for a later mount, but not while a kept position is still waiting to be put back.
        const session = sessionRef.current
        if (session && restoreRef.current === null) {
            // Held at the answer is following too: a return lands on the latest again.
            const following = followingRef.current || atAnswerRef.current
            writeTranscriptPosition(session, {scrollTop: following ? null : el.scrollTop})
        }
    }, [])

    const follow = useCallback(
        (el: HTMLDivElement) => {
            const restore = restoreRef.current
            if (restore !== null) {
                // Still loading, or a hidden pane: hold the kept position until there is a layout.
                if (el.clientHeight === 0 || isEmptyContent(contentRef.current)) return
                restoreRef.current = null
                followingRef.current = false
                pinnedRef.current = true
                // From the top: the transcript window renders the same older turns again, and
                // turns added while away are below. Clamped when the content is now shorter.
                el.scrollTop = Math.max(0, Math.min(restore, endOf(el)))
                return
            }
            if (atAnswerRef.current) {
                const answer = Array.from(el.querySelectorAll<HTMLElement>(`[${ANSWER_ATTR}]`)).at(
                    -1,
                )
                if (answer) {
                    const top =
                        answer.getBoundingClientRect().top -
                        el.getBoundingClientRect().top +
                        el.scrollTop
                    scrollTo(el, Math.max(0, Math.min(endOf(el), top - ANCHOR_GAP_PX)), false)
                    return
                }
            }
            // A glide under way keeps gliding to the moved end; landing at once would cut it.
            if (followingRef.current)
                scrollTo(el, endOf(el), seenLiveRef.current || glidingRef.current)
        },
        [scrollTo],
    )

    const dropPress = useCallback(() => {
        if (pressRef.current) clearTimeout(pressRef.current.timer)
        pressRef.current = null
    }, [])

    const release = useCallback(() => {
        atAnswerRef.current = false
        glidingRef.current = false
        restoreRef.current = null
    }, [])

    const onScroll = useCallback(() => {
        const el = ref.current
        if (!el || el.clientHeight === 0) return
        const last = lastRef.current
        const gap = endOf(el) - el.scrollTop
        // Only the reader moves up while the content does not shrink; at the very end it is a bounce.
        const movedUp = el.scrollTop < last.top && el.scrollHeight >= last.scrollHeight
        if (movedUp && gap > 1) followingRef.current = false
        else if (gap <= AT_END_PX && !movedUp && pressRef.current?.kind !== "opens")
            followingRef.current = true
        measure(el)
    }, [measure])

    const jumpToLatest = useCallback(() => {
        const el = ref.current
        if (!el) return
        release()
        dropPress()
        followingRef.current = true
        setShowJump(false)
        scrollTo(el, endOf(el), true)
        // The button goes away under the focus: the transcript takes it, so the keys scroll it.
        el.tabIndex = -1
        el.style.outline = "none"
        el.focus({preventScroll: true})
    }, [release, dropPress, scrollTo])

    // A screen kept mounted across a session switch must not carry the last session's position; it
    // takes the position kept for the session it now shows.
    useLayoutEffect(() => {
        if (sessionRef.current === sessionId) return
        sessionRef.current = sessionId
        followingRef.current = true
        atAnswerRef.current = openAt === "answer"
        dropPress()
        pinnedRef.current = false
        seenLiveRef.current = false
        glidingRef.current = false
        restoreRef.current = savedScrollTop(sessionId)
    }, [sessionId, openAt, dropPress])

    useLayoutEffect(() => {
        if (!live) return
        seenLiveRef.current = true
        atAnswerRef.current = false
    }, [live, sessionId])

    // New words, or a new turn: they grow at the end, so a reader who is there stays there.
    useLayoutEffect(() => {
        const el = ref.current
        if (!el) return
        follow(el)
        measure(el)
    }, [content, follow, measure])

    // A transcript keeps growing after its content landed: a fence finishes highlighting, an image
    // loads, a tool card lays itself out, the pane changes its width.
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const observer = new ResizeObserver(() => {
            if (el.clientHeight === 0) return
            // A new width reflows everything: land at once, the next resize would cut a glide.
            if (el.clientWidth !== lastRef.current.width) pinnedRef.current = false
            // While what the reader pressed still moves, nothing scrolls: chasing an end that is
            // still shrinking jumps to it and back. The press settles once the motion is over.
            if (!pressRef.current) follow(el)
            measure(el)
        })
        observer.observe(el)
        for (const child of Array.from(el.children)) observer.observe(child)
        // A new turn is a new child: it is observed when it comes.
        const children = new MutationObserver((records) => {
            for (const record of records)
                for (const node of Array.from(record.addedNodes))
                    if (node instanceof Element) observer.observe(node)
        })
        children.observe(el, {childList: true})
        return () => {
            observer.disconnect()
            children.disconnect()
        }
    }, [hasContent, sessionId, follow, measure])

    // The reader's own input. Listened on the scroller, so a tap in the composer or a key typed
    // there never counts.
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const onKey = (event: KeyboardEvent) => {
            if (SCROLL_KEYS.has(event.key)) release()
        }
        // A click fires for Enter and Space too, before what it opens is laid out.
        const onPress = (event: MouseEvent) => {
            release()
            const kind = pressKind(event.target)
            if (!kind) return
            const wasFollowing = followingRef.current || Boolean(pressRef.current?.wasFollowing)
            dropPress()
            if (kind === "opens") {
                followingRef.current = false
                // Ends a glide to the end that still runs.
                el.scrollTo({top: el.scrollTop})
            }
            const timer = setTimeout(() => {
                pressRef.current = null
                const atEnd = endOf(el) - el.scrollTop <= AT_END_PX
                if (atEnd && (wasFollowing || kind === "closes")) followingRef.current = true
                follow(el)
                measure(el)
            }, PRESS_SETTLES_MS)
            pressRef.current = {kind, wasFollowing, timer}
        }
        // A glide the reader did not end but that stopped short (cut by a layout) lands at once.
        // The instant landing of a long jump ends a scroll too, with its glide still to run.
        const onScrollEnd = () => {
            if (landedRef.current) {
                landedRef.current = false
                return
            }
            if (glidingRef.current) {
                pinnedRef.current = false
                follow(el)
            }
            measure(el)
        }
        el.addEventListener("wheel", release, {passive: true})
        el.addEventListener("touchmove", release, {passive: true})
        el.addEventListener("pointerdown", release, {passive: true})
        el.addEventListener("keydown", onKey)
        el.addEventListener("click", onPress, {capture: true})
        el.addEventListener("scrollend", onScrollEnd)
        return () => {
            el.removeEventListener("wheel", release)
            el.removeEventListener("touchmove", release)
            el.removeEventListener("pointerdown", release)
            el.removeEventListener("keydown", onKey)
            el.removeEventListener("click", onPress, {capture: true})
            el.removeEventListener("scrollend", onScrollEnd)
        }
    }, [hasContent, sessionId, follow, measure, release, dropPress])

    useEffect(() => dropPress, [dropPress])

    return {ref, onScroll, jumpToLatest, showJump, edgeMask}
}
