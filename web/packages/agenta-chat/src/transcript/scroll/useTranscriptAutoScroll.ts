import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react"

import {useReducedMotion} from "motion/react"

import {SCROLL_FADE_TOP_PX, clippedEdges, scrollEdgeMask, shouldRevealJump} from "../../assets"

import {ANSWER_ATTR, ARRIVED_ANSWER_ATTR, LAST_TURN_ATTR} from "./attributes"
import {readTranscriptPosition, writeTranscriptPosition} from "./transcriptPosition"

/** Follow keeps tracking appends from this close to the bottom. Deliberately small and NOT the
 * pill's threshold: auto-scrolling someone who has scrolled up to read is the worse failure. */
export const NEAR_BOTTOM_PX = 80

/** Space above an anchored answer: clear of the top fade. */
const ANCHOR_GAP_PX = SCROLL_FADE_TOP_PX + 8

/** Past this many viewports a glide reads as slow, so the pin jumps instead. */
const GLIDE_MAX_VIEWPORTS = 2

/** The kept position to put back, or null when the session opens at its latest message. */
const savedScrollTop = (sessionId: string | undefined): number | null =>
    sessionId ? (readTranscriptPosition(sessionId)?.scrollTop ?? null) : null

/** The anchor a transcript opened "at the answer" holds until the reader scrolls. */
const OPEN_AT_ANSWER = "__open-at-answer__"

/** Content with nothing in it yet: the transcript is still loading. */
const isEmptyContent = (content: unknown) => Array.isArray(content) && content.length === 0

/** Keys that scroll the transcript; one is the reader taking over. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "])

/**
 * Starts the transcript at the latest message (or the last answer's top); follows appends only near the bottom.
 * An answer that arrives while following is anchored at its first line, not its last, until the
 * reader's first scroll input (input, not position: browser scroll anchoring also moves scrollTop).
 * With a `sessionId`, the position is kept per session and a remount puts it back (design D6).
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
    const initialAnchor = openAt === "answer" ? OPEN_AT_ANSWER : null
    const ref = useRef<HTMLDivElement | null>(null)
    // Starts true so the first content render pins to the latest message.
    const nearBottomRef = useRef(true)
    // The arrived answer that started the anchor; holding it counts as following.
    const anchorRef = useRef<string | null>(initialAnchor)
    // Answers the reader took over from; never anchored again.
    const releasedRef = useRef(new Set<string>())
    // The jump pill is a SEPARATE, much further threshold (`shouldRevealJump`, shared with the
    // desktop): leaving the follow band means "stop auto-scrolling", not "offer a way back".
    const [showJump, setShowJump] = useState(false)
    // The scroller's edge fades, from the same measurements: they are its scroll state, not a
    // decoration, so the first message is never dimmed while the transcript sits at its top.
    const [edgeMask, setEdgeMask] = useState("none")
    // Native smooth scroll does not follow the reduced-motion setting by itself.
    const reduced = Boolean(useReducedMotion())
    const reducedRef = useRef(reduced)
    reducedRef.current = reduced
    // The first pin of a session lands instantly; later appends glide.
    const pinnedRef = useRef(false)
    const seenLiveRef = useRef(false)
    // Where a glide is heading; while set, the glide's own scroll events are not the reader leaving.
    const glideToRef = useRef<number | null>(null)
    // A position kept from an earlier mount of this session, waiting for the transcript to load.
    const restoreRef = useRef(savedScrollTop(sessionId))
    const contentRef = useRef(content)
    contentRef.current = content
    const sessionRef = useRef(sessionId)

    const scrollTo = useCallback((el: HTMLDivElement, top: number, smooth: boolean) => {
        const distance = Math.abs(top - el.scrollTop)
        const glide =
            smooth &&
            pinnedRef.current &&
            !reducedRef.current &&
            distance > 1 &&
            distance <= el.clientHeight * GLIDE_MAX_VIEWPORTS
        pinnedRef.current = true
        if (!glide) {
            glideToRef.current = null
            el.scrollTop = top
            return
        }
        glideToRef.current = top
        el.scrollTo({top, behavior: "smooth"})
    }, [])

    const measure = useCallback((el: HTMLDivElement) => {
        // A pane hidden behind the config split measures 0 everywhere; that is not the reader moving.
        if (el.clientHeight === 0) return
        const glideTo = glideToRef.current
        if (glideTo !== null && Math.abs(el.scrollTop - glideTo) <= 2) glideToRef.current = null
        nearBottomRef.current =
            glideToRef.current !== null ||
            el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
        // No pill while anchored: the reader has not scrolled away.
        const next = !nearBottomRef.current && !anchorRef.current && shouldRevealJump(el)
        setShowJump((prev) => (prev === next ? prev : next))
        const edges = clippedEdges(el)
        const mask = scrollEdgeMask(edges.top, edges.bottom)
        setEdgeMask((prev) => (prev === mask ? prev : mask))
        // Kept for a later mount, but not while a kept position is still waiting to be put back.
        const session = sessionRef.current
        if (session && restoreRef.current === null) {
            // Following an anchored answer is following: a return lands on the latest again.
            const following = nearBottomRef.current || anchorRef.current !== null
            writeTranscriptPosition(session, {scrollTop: following ? null : el.scrollTop})
        }
    }, [])

    /** Pin while following: to the bottom, but never past the top of an answer that just arrived. */
    const follow = useCallback(
        (el: HTMLDivElement) => {
            const restore = restoreRef.current
            if (restore !== null) {
                // Still loading, or a hidden pane: hold the kept position until there is a layout.
                if (el.clientHeight === 0 || isEmptyContent(contentRef.current)) return
                restoreRef.current = null
                pinnedRef.current = true
                glideToRef.current = null
                // From the top: the transcript window renders the same older turns again, and
                // turns added while away are below. Clamped when the content is now shorter.
                el.scrollTop = Math.max(0, Math.min(restore, el.scrollHeight - el.clientHeight))
                return
            }
            if (!nearBottomRef.current && !anchorRef.current) return
            if (!anchorRef.current) {
                const key = el
                    .querySelector(`[${ARRIVED_ANSWER_ATTR}]`)
                    ?.getAttribute(ARRIVED_ANSWER_ATTR)
                if (key && !releasedRef.current.has(key)) anchorRef.current = key
            }
            // The last answer, not the marker: post-run adoption can remount the turn under a new id.
            const answer = anchorRef.current
                ? el.querySelector<HTMLElement>(`[${LAST_TURN_ATTR}] [${ANSWER_ATTR}]`)
                : null
            if (!answer) {
                const held = anchorRef.current
                // Answer briefly out of the DOM (transcript re-adoption, a resumed run): hold still.
                if (held && !el.querySelector(`[${LAST_TURN_ATTR}="user"]`)) return
                // A message sent after the answer ends the anchor.
                if (held) releasedRef.current.add(held)
                anchorRef.current = null
                scrollTo(el, el.scrollHeight - el.clientHeight, seenLiveRef.current)
                return
            }
            const answerTop =
                answer.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
            const bottom = el.scrollHeight - el.clientHeight
            scrollTo(
                el,
                Math.max(0, Math.min(bottom, answerTop - ANCHOR_GAP_PX)),
                seenLiveRef.current,
            )
        },
        [scrollTo],
    )

    // Also releases an arrived answer never anchored, so scrolling back down does not snap to it.
    const release = useCallback(() => {
        const el = ref.current
        const arrived = el
            ?.querySelector(`[${ARRIVED_ANSWER_ATTR}]`)
            ?.getAttribute(ARRIVED_ANSWER_ATTR)
        if (arrived) releasedRef.current.add(arrived)
        if (anchorRef.current) releasedRef.current.add(anchorRef.current)
        anchorRef.current = null
        glideToRef.current = null
        restoreRef.current = null
    }, [])

    const onScroll = useCallback(() => {
        const el = ref.current
        if (el) measure(el)
    }, [measure])

    const jumpToLatest = useCallback(() => {
        const el = ref.current
        if (!el) return
        release()
        nearBottomRef.current = true
        setShowJump(false)
        scrollTo(el, el.scrollHeight - el.clientHeight, true)
    }, [release, scrollTo])

    // A screen kept mounted across a session switch must not carry the last session's position; it
    // takes the position kept for the session it now shows.
    useLayoutEffect(() => {
        if (sessionRef.current === sessionId) return
        sessionRef.current = sessionId
        nearBottomRef.current = true
        anchorRef.current = initialAnchor
        pinnedRef.current = false
        seenLiveRef.current = false
        glideToRef.current = null
        restoreRef.current = savedScrollTop(sessionId)
    }, [sessionId, initialAnchor])

    useLayoutEffect(() => {
        if (live) seenLiveRef.current = true
    }, [live, sessionId])

    useLayoutEffect(() => {
        const el = ref.current
        if (!el) return
        // Pinned: land on the newest turn first, then read the edges from where that left us.
        // Parked mid-scroll: streamed growth moves the newest turn further away without firing a
        // scroll event, so re-measure on content instead of waiting for a gesture that never comes.
        follow(el)
        measure(el)
    }, [content, follow, measure])

    // The pin above measures at layout time, but a transcript keeps growing after that — a fence
    // finishes highlighting, an image loads, a tool card lays itself out. Without this the opening
    // pin lands on a fraction of the final height and a long chat reads as starting at the top.
    // Follow growth at the bottom; parked mid-scroll, re-measure (a shrink clamps without a scroll event).
    useEffect(() => {
        const el = ref.current
        if (!el) return
        let width = el.clientWidth
        const observer = new ResizeObserver(() => {
            if (el.clientHeight === 0) return
            // A new width reflows everything: land at once, a glide would be cut by the next resize.
            if (el.clientWidth !== width) pinnedRef.current = false
            width = el.clientWidth
            follow(el)
            measure(el)
        })
        observer.observe(el)
        for (const child of Array.from(el.children)) observer.observe(child)
        return () => observer.disconnect()
    }, [content, follow, measure])

    // The reader's own scroll input ends an anchor. Listened on the scroller, so a tap in the
    // composer or a key typed there never counts.
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const onKey = (event: KeyboardEvent) => {
            if (SCROLL_KEYS.has(event.key)) release()
        }
        el.addEventListener("wheel", release, {passive: true})
        el.addEventListener("touchmove", release, {passive: true})
        el.addEventListener("pointerdown", release, {passive: true})
        el.addEventListener("keydown", onKey)
        // A glide the reader did not end but that stopped short (cut by a layout) lands at once.
        const onScrollEnd = () => {
            if (glideToRef.current !== null) {
                pinnedRef.current = false
                follow(el)
            }
            measure(el)
        }
        el.addEventListener("scrollend", onScrollEnd)
        return () => {
            el.removeEventListener("scrollend", onScrollEnd)
            el.removeEventListener("wheel", release)
            el.removeEventListener("touchmove", release)
            el.removeEventListener("pointerdown", release)
            el.removeEventListener("keydown", onKey)
        }
    }, [content, follow, measure, release])

    return {ref, onScroll, jumpToLatest, showJump, edgeMask}
}
