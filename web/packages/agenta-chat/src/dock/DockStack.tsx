import {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type MouseEvent,
} from "react"

import {useT} from "@agenta/i18n"
import chatDockCatalog from "@agenta/i18n/catalogs/chat.dock"
import {isOnScreen, isOverlayOpen} from "@agenta/shared/utils"
import {DockCompactProvider, DockEdge, DockLine, useDockCompactWidth} from "@agenta/ui/dock"
import {useIsPhone} from "@agenta/ui/phone"
import {cn} from "@agenta/ui/styles"
import {LiftSurface, TooltipProvider} from "@agenta/ui/ui"

import type {DockFoot} from "./foot"
import {DockSlotContext, type DockAnswerOptions, type DockArrival, type DockSlot} from "./slot"
import {DOCK_ORDER, type DockEntry} from "./types"

/** Each card behind sits 10px higher and 2.5% of the stack's width narrower a side, per place. */
const EDGE_STEP = 10
const EDGE_INSET = 0.025
/** Its line fades with its place: the border token mixed into the background. */
const EDGE_LINE = [
    "[&>:nth-child(1)]:[--border:color-mix(in_srgb,var(--dock-edge-line)_85%,var(--background))]",
    "[&>:nth-child(2)]:[--border:color-mix(in_srgb,var(--dock-edge-line)_60%,var(--background))]",
    "[&>:nth-child(3)]:[--border:color-mix(in_srgb,var(--dock-edge-line)_35%,var(--background))]",
]
/** Cards shown behind the front dock: three, two when compact. ⌥↓ still reaches every dock. */
const MAX_EDGES = 3
const PHONE_EDGES = 2

type Phase = "open" | "folding" | "folded"

interface SlotState {
    phase: Phase
    failure: string | null
    working: boolean
    activity: string | null
    /** The reader cannot answer it. */
    locked: boolean
    /** The requests the last answer was for. */
    asked: readonly string[]
    /** Counts reopenings: a new request gets a new dock, not the values of the last one. */
    round: number
}

const IDLE: SlotState = {
    phase: "open",
    failure: null,
    working: false,
    activity: null,
    locked: false,
    asked: [],
    round: 0,
}

/** Matches `--duration-base` and `--ease-out`: the Web Animations API takes no CSS variables. */
const SWAP_HEIGHT = {duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)"}

/** A second tap on an answer lands on the dock that comes next: too soon to have read it. */
const DOUBLE_TAP_MS = 500

const reducedMotion = () =>
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

export interface DockStackHandle {
    /** Brings a dock to the front, as a click on its edge does (a transcript "… below" row). */
    bringForward: (key: string) => void
}

export interface DockStackProps {
    entries: DockEntry[]
    /** Whether keys on screen belong to this conversation (two can be on screen). */
    ownsKeys?: (element: HTMLElement) => boolean
    /** Where focus goes when the last dock closes under it: the composer. */
    focusComposer?: () => void
    /** Who has the foot of a phone chat (`useDockFoot`). Omitted, the stack always stands whole. */
    foot?: DockFoot
    /** How many requests of this chat a sent message skips; the folded line says so. */
    skips?: number
}

const byOrder = (entries: DockEntry[]) =>
    entries
        .map((entry, index) => ({entry, index}))
        .sort(
            (a, b) =>
                DOCK_ORDER.indexOf(a.entry.kind) - DOCK_ORDER.indexOf(b.entry.kind) ||
                a.index - b.index,
        )
        .map(({entry}) => entry)

/**
 * The docks above the composer as one stack: the dock in front whole, every other waiting dock as
 * an edge above it. It owns where each dock stands and how an answer closes it; the docks draw
 * themselves with `DockShell`.
 */
export const DockStack = forwardRef<DockStackHandle, DockStackProps>(function DockStack(
    {entries, ownsKeys, focusComposer, foot, skips = 0},
    ref,
) {
    const t = useT(chatDockCatalog)
    const [measured, measure] = useDockCompactWidth()
    const [stack, setStack] = useState<HTMLDivElement | null>(null)
    const [width, setWidth] = useState(0)
    const stackRef = useCallback(
        (element: HTMLDivElement | null) => {
            measure(element)
            setStack(element)
        },
        [measure],
    )
    useLayoutEffect(() => {
        if (!stack) return
        const read = () => setWidth(stack.getBoundingClientRect().width)
        read()
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(read)
        observer.observe(stack)
        return () => observer.disconnect()
    }, [stack])
    const phoneWindow = useIsPhone()
    const phone = phoneWindow || measured === true
    const folded = foot?.place === "reply"
    const foldedRef = useRef(folded)
    foldedRef.current = folded
    const [states, setStates] = useState<Record<string, SlotState>>({})
    const [frontKey, setFrontKey] = useState<string | null>(null)
    const [arrival, setArrival] = useState<DockArrival>("open")
    /** Requests that arrived behind a dock the user works in: their edge slides up into the stack. */
    const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())
    const [announcement, setAnnouncement] = useState("")
    /** The open front dock the host took away (a composer send): it folds out like an answer. */
    const [leaving, setLeaving] = useState<{entry: DockEntry; slot: DockSlot} | null>(null)
    /** The open front dock of the last commit, which the next commit may find gone. */
    const shownBefore = useRef<{entry: DockEntry; slot: DockSlot} | null>(null)
    const frontRef = useRef<HTMLDivElement>(null)

    const stateOf = (key: string) => states[key] ?? IDLE
    const patch = useCallback((key: string, next: Partial<SlotState>) => {
        setStates((prev) => ({...prev, [key]: {...(prev[key] ?? IDLE), ...next}}))
    }, [])

    const ordered = useMemo(() => byOrder(entries), [entries])
    // A folded dock stays mounted (its values survive a failed answer) but leaves the stack.
    const waiting = ordered.filter((entry) => stateOf(entry.key).phase !== "folded")
    const folding = waiting.find((entry) => stateOf(entry.key).phase === "folding")
    const front = folding ?? waiting.find((entry) => entry.key === frontKey) ?? waiting[0] ?? null

    // A request that appears takes the front, unless the user is working in another request. The
    // queue never holds it back: the request is why the run stopped.
    const seen = useRef<Set<string>>(new Set())
    useLayoutEffect(() => {
        const keys = ordered.map((entry) => entry.key)
        // Answered, and now it asks only for requests that the answer did not cover.
        const reopened = ordered.flatMap(({key, asks}) => {
            const {phase, asked} = stateOf(key)
            const isNew = asks?.length && !asks.some((id) => asked.includes(id))
            return phase !== "open" && isNew ? [key] : []
        })
        const arrived = keys.filter((key) => !seen.current.has(key) || reopened.includes(key))
        seen.current = new Set(keys)
        const last = shownBefore.current
        if (last && !keys.includes(last.entry.key) && !folded && !reducedMotion()) setLeaving(last)
        // Forget the state of requests that left.
        setStates((prev) => {
            const kept = Object.fromEntries(
                Object.entries(prev)
                    .filter(([key]) => keys.includes(key))
                    .map(([key, state]) => [
                        key,
                        reopened.includes(key) ? {...IDLE, round: state.round + 1} : state,
                    ]),
            )
            return reopened.length === 0 && Object.keys(kept).length === Object.keys(prev).length
                ? prev
                : kept
        })
        if (arrived.length === 0) return
        const working =
            front !== null &&
            front.kind !== "queue" &&
            (stateOf(front.key).working ||
                Boolean(frontRef.current?.contains(document.activeElement)))
        // Queued messages ask nothing, so they never take the front from a request.
        const first = ordered.find(
            (entry) =>
                arrived.includes(entry.key) && (entry.kind !== "queue" || ordered.length === 1),
        )
        if (working || !first) {
            setFresh((prev) => new Set([...prev, ...arrived]))
            return
        }
        // The queue hides under the pointer's last click: its focus moves on instead of dropping.
        if (front?.kind === "queue" && frontRef.current?.contains(document.activeElement))
            focusComposer?.()
        setFrontKey(first.key)
        setArrival("open")
        // `front` and the states are read at the moment a request arrives, on purpose.
    }, [ordered])

    // A fresh edge draws once flush with the front dock, then moves to its place (top transition).
    useEffect(() => {
        if (fresh.size === 0) return
        const settled = [...fresh]
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() =>
                setFresh((prev) => new Set([...prev].filter((key) => !settled.includes(key)))),
            )
        })
        return () => cancelAnimationFrame(frame)
    }, [fresh])

    const frontKeyNow = front?.key ?? null

    // Queued messages ask nothing, so they stand above the composer.
    const waitingKey =
        front && front.kind !== "queue" && !stateOf(front.key).locked ? front.key : null
    const raised = arrival === "swap"
    const onWaiting = foot?.onWaiting
    useLayoutEffect(() => {
        onWaiting?.(waitingKey === null ? null : {key: waitingKey, raised})
    }, [onWaiting, waitingKey, raised])

    // A swap keeps one shell: it eases from the old dock's height to the new one's.
    const swapFrom = useRef<number | null>(null)
    const swapHeight = useRef<Animation | null>(null)
    const surface = () => frontRef.current?.querySelector<HTMLElement>("[data-dock-surface]")
    useLayoutEffect(() => {
        const from = swapFrom.current
        swapFrom.current = null
        const shell = surface()
        if (from === null || !shell?.animate || reducedMotion()) return
        const to = shell.offsetHeight
        if (from === to) return
        swapHeight.current = shell.animate(
            [{height: `${from}px`}, {height: `${to}px`}],
            SWAP_HEIGHT,
        )
    }, [frontKeyNow])

    const show = foot?.show
    const bringForward = useCallback(
        (key: string) => {
            show?.()
            if (key === frontKeyNow) return
            setFresh((prev) => {
                if (!prev.has(key)) return prev
                const next = new Set(prev)
                next.delete(key)
                return next
            })
            // Read before the cancel, so a click in the middle of a swap starts from that height.
            swapFrom.current = surface()?.offsetHeight ?? null
            swapHeight.current?.cancel()
            setFrontKey(key)
            setArrival("swap")
        },
        [frontKeyNow, show],
    )
    useImperativeHandle(ref, () => ({bringForward}), [bringForward])

    // ⌥↓ / ⌥↑ cycle the waiting docks, from anywhere in this conversation.
    const cycle = useRef({waiting, frontKeyNow, ownsKeys, bringForward})
    cycle.current = {waiting, frontKeyNow, ownsKeys, bringForward}
    const cycles = waiting.length >= 2
    useEffect(() => {
        if (!cycles) return
        const onKeyDown = (event: KeyboardEvent) => {
            if (!event.altKey || event.metaKey || event.ctrlKey) return
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
            const root = frontRef.current
            if (!root || event.defaultPrevented || isOverlayOpen() || !isOnScreen(root)) return
            const now = cycle.current
            if (now.ownsKeys && !now.ownsKeys(root)) return
            event.preventDefault()
            const at = Math.max(
                0,
                now.waiting.findIndex((entry) => entry.key === now.frontKeyNow),
            )
            const step = event.key === "ArrowDown" ? 1 : -1
            now.bringForward(now.waiting[(at + step + now.waiting.length) % now.waiting.length].key)
        }
        document.addEventListener("keydown", onKeyDown)
        return () => document.removeEventListener("keydown", onKeyDown)
    }, [cycles])

    // Nothing moves in a folded stack, so a dock on its way out is gone at once.
    const foldingKey = folding?.key
    useEffect(() => {
        if (!folded) return
        setLeaving(null)
        if (foldingKey) patch(foldingKey, {phase: "folded"})
    }, [folded, foldingKey, patch])

    const answeredAt = useRef(-DOUBLE_TAP_MS)
    const focusAfterAnswer = useRef(false)
    const answer = useCallback(
        (entry: DockEntry) =>
            async (run: () => unknown, options: DockAnswerOptions): Promise<boolean> => {
                // Read now: the fold makes the dock inert, which drops the focus to the page.
                focusAfterAnswer.current = Boolean(
                    frontRef.current?.contains(document.activeElement),
                )
                answeredAt.current = performance.now()
                patch(entry.key, {
                    phase: reducedMotion() || foldedRef.current ? "folded" : "folding",
                    failure: null,
                    asked: entry.asks ?? [],
                })
                try {
                    const result = await run()
                    if (result === false) throw new Error()
                    setAnnouncement(
                        t("chat.dock.outcome", {outcome: options.outcome, name: entry.name}),
                    )
                    return true
                } catch (error) {
                    const {failureText} = options
                    const message =
                        (typeof failureText === "function" ? failureText(error) : failureText) ||
                        (error instanceof Error && error.message) ||
                        t("chat.dock.answerFailed")
                    focusAfterAnswer.current = false
                    patch(entry.key, {phase: "open", failure: message})
                    setFrontKey(entry.key)
                    setArrival("open")
                    return false
                }
            },
        // `t` is read at call time.
        [patch],
    )

    // Focus after an answer: the next dock's heading, else the composer.
    useEffect(() => {
        if (!focusAfterAnswer.current || folding) return
        focusAfterAnswer.current = false
        const heading = frontRef.current?.querySelector<HTMLElement>("[data-dock-heading]")
        if (heading) heading.focus()
        else focusComposer?.()
    })

    // Show hides the composer and its focus with it: the dock's name takes the focus.
    const focusOnShow = useRef(false)
    useLayoutEffect(() => {
        if (folded || !focusOnShow.current) return
        focusOnShow.current = false
        frontRef.current
            ?.querySelector<HTMLElement>("[data-dock-heading]")
            ?.focus({preventScroll: true})
    }, [folded])

    const reply = foot?.place === "dock" ? foot.reply : null
    const slots = useMemo(() => {
        const map = new Map<string, DockSlot>()
        const open = ordered.filter((entry) => stateOf(entry.key).phase !== "folded")
        for (const entry of ordered) {
            const state = stateOf(entry.key)
            const at = open.indexOf(entry)
            map.set(entry.key, {
                key: entry.key,
                name: entry.name,
                status: entry.status,
                front: entry.key === front?.key && state.phase === "open",
                arrival: entry.key === front?.key ? arrival : "none",
                place: open.length > 1 && at >= 0 ? {at: at + 1, count: open.length} : null,
                failure: state.failure,
                answer: answer(entry),
                setWorking: (working) => {
                    if (stateOf(entry.key).working !== working) patch(entry.key, {working})
                },
                setActivity: (activity) => {
                    if (stateOf(entry.key).activity !== activity) patch(entry.key, {activity})
                },
                setLocked: (locked) => {
                    if (stateOf(entry.key).locked !== locked) patch(entry.key, {locked})
                },
                reply,
                ownsKeys: ownsKeys ?? (() => true),
            })
        }
        return map
        // `stateOf` reads `states`, which is a dependency.
    }, [ordered, states, front?.key, arrival, answer, patch, ownsKeys, reply])

    const shownNow =
        front && stateOf(front.key).phase === "open"
            ? {entry: front, slot: slots.get(front.key)!}
            : null
    useEffect(() => {
        shownBefore.current = shownNow
    })

    if (ordered.length === 0 && !leaving) return null

    // The cards behind follow the front dock in order and go around: the nearest is the next one.
    const at = waiting.findIndex((entry) => entry.key === front?.key)
    const behind = at < 0 ? waiting : [...waiting.slice(at + 1), ...waiting.slice(0, at)]
    const edges = behind.slice(0, phone ? PHONE_EDGES : MAX_EDGES)

    const dropSecondTap = (event: MouseEvent) => {
        // `detail` is 0 for a press of a key.
        if (event.detail === 0) return
        if (performance.now() - answeredAt.current > DOUBLE_TAP_MS) return
        event.preventDefault()
        event.stopPropagation()
    }

    /** What a sent message does to the docks; a message that skips none leaves the front one named. */
    const lineText = (entry: DockEntry) => {
        // An answer that did not go through: its banner is folded away with the dock.
        const {failure} = stateOf(entry.key)
        if (failure) return failure
        if (skips === 0) return t("chat.dock.region", {status: entry.status, name: entry.name})
        if (skips > 1 || entry.kind === "session-approval")
            return t("chat.dock.skipsRequests", {count: skips})
        if (entry.kind === "approval") return t("chat.dock.skipsApproval")
        return t(entry.kind === "question" ? "chat.dock.skipsQuestion" : "chat.dock.skipsStep")
    }

    return (
        // The docks' key hints and segments carry their own tooltips, in every host.
        <TooltipProvider>
            <DockCompactProvider value={measured}>
                <div ref={stackRef} className="relative shrink-0" data-dock-stack>
                    {folded && front ? (
                        <LiftSurface phone={phoneWindow}>
                            <div>
                                <DockLine
                                    mark={front.mark}
                                    text={lineText(front)}
                                    action={t("chat.dock.show")}
                                    onAction={() => {
                                        focusOnShow.current = true
                                        foot?.show()
                                    }}
                                />
                            </div>
                        </LiftSurface>
                    ) : null}
                    {/* Hidden, not gone: what the user filled in is there again on Show. */}
                    <div
                        hidden={folded}
                        onMouseDownCapture={dropSecondTap}
                        onClickCapture={dropSecondTap}
                    >
                        {/* Before the front dock: Tab reaches the edges first (Spec, s-focus). */}
                        {leaving ? (
                            <div
                                inert
                                className="ag-dock-fold"
                                onAnimationEnd={(event) => {
                                    if (event.target !== event.currentTarget) return
                                    setLeaving(null)
                                    // The dock under it was hidden: it opens now.
                                    setArrival("open")
                                }}
                            >
                                <DockSlotContext.Provider value={{...leaving.slot, front: false}}>
                                    {leaving.entry.render()}
                                </DockSlotContext.Provider>
                            </div>
                        ) : null}
                        {front && edges.length > 0 && !leaving ? (
                            <div
                                className={cn(
                                    "pointer-events-none absolute inset-x-0 top-0 z-10 [--dock-edge-line:var(--border)]",
                                    EDGE_LINE,
                                )}
                            >
                                {edges.map((entry, index) => {
                                    const depth = index + 1
                                    const top = fresh.has(entry.key) ? 0 : -EDGE_STEP * depth
                                    const activity = stateOf(entry.key).activity
                                    return (
                                        <DockEdge
                                            key={entry.key}
                                            label={t("chat.dock.bringForward", {
                                                name: entry.name,
                                                status: activity ?? entry.status,
                                            })}
                                            top={top}
                                            inset={Math.round(width * EDGE_INSET * depth)}
                                            zIndex={edges.length - index}
                                            onSelect={() => bringForward(entry.key)}
                                        />
                                    )
                                })}
                            </div>
                        ) : null}
                        {ordered.map((entry) => {
                            const state = stateOf(entry.key)
                            const isFront = entry.key === front?.key
                            return (
                                <div
                                    key={`${entry.key}:${state.round}`}
                                    ref={isFront ? frontRef : undefined}
                                    hidden={!isFront || leaving !== null}
                                    inert={!isFront || state.phase !== "open"}
                                    className={cn(
                                        isFront && state.phase === "folding" && "ag-dock-fold",
                                        isFront &&
                                            state.phase === "open" &&
                                            arrival === "open" &&
                                            "ag-dock-open",
                                    )}
                                    onAnimationEnd={(event) => {
                                        if (event.target !== event.currentTarget) return
                                        if (state.phase === "folding")
                                            patch(entry.key, {phase: "folded"})
                                    }}
                                >
                                    <DockSlotContext.Provider value={slots.get(entry.key) ?? null}>
                                        {entry.render()}
                                    </DockSlotContext.Provider>
                                </div>
                            )
                        })}
                    </div>
                    {/* The outcome of a closed dock ("Approved: Slack"); the dock itself is gone. */}
                    <p role="status" aria-live="polite" className="sr-only">
                        {announcement}
                    </p>
                </div>
            </DockCompactProvider>
        </TooltipProvider>
    )
})
