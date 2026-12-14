import {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react"

import {useT} from "@agenta/i18n"
import chatDockCatalog from "@agenta/i18n/catalogs/chat.dock"
import {isOnScreen, isOverlayOpen} from "@agenta/shared/utils"
import {useDockPhone} from "@agenta/ui/dock"
import {cn} from "@agenta/ui/styles"
import {Badge, Spinner, TooltipProvider} from "@agenta/ui/ui"

import {DockSlotContext, type DockAnswerOptions, type DockArrival, type DockSlot} from "./slot"
import {DOCK_ORDER, type DockEntry} from "./types"

/** Each dock behind shows this much above the one in front of it, and is this much narrower a side. */
const EDGE_STEP = 6
const EDGE_INSET = 8
/** A risen edge shows 30px: enough for its Mark, name and badge. */
const EDGE_RISEN = 30
/** A phone shows two edges at most; a desktop shows every edge. */
const PHONE_EDGES = 2
/** How long a request that arrived behind stays risen before its edge settles. */
const FRESH_MS = 1200

type Phase = "open" | "folding" | "folded"

interface SlotState {
    phase: Phase
    busy: boolean
    failure: string | null
    working: boolean
    activity: string | null
}

const IDLE: SlotState = {phase: "open", busy: false, failure: null, working: false, activity: null}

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
    /** Called with the front dock's key as it changes. */
    onFrontChange?: (key: string | null) => void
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
    {entries, ownsKeys, focusComposer, onFrontChange},
    ref,
) {
    const t = useT(chatDockCatalog)
    const phone = useDockPhone()
    const [states, setStates] = useState<Record<string, SlotState>>({})
    const [frontKey, setFrontKey] = useState<string | null>(null)
    const [arrival, setArrival] = useState<DockArrival>("open")
    const [risen, setRisen] = useState<string | null>(null)
    /** Requests that arrived behind a dock the user works in: their edge rises once, with a dot. */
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

    // A request that appears takes the front, unless the user is working in the front dock.
    const seen = useRef<Set<string>>(new Set())
    useLayoutEffect(() => {
        const keys = ordered.map((entry) => entry.key)
        const arrived = keys.filter((key) => !seen.current.has(key))
        seen.current = new Set(keys)
        const last = shownBefore.current
        if (last && !keys.includes(last.entry.key) && !reducedMotion()) setLeaving(last)
        // Forget the state of requests that left.
        setStates((prev) => {
            const kept = Object.fromEntries(
                Object.entries(prev).filter(([key]) => keys.includes(key)),
            )
            return Object.keys(kept).length === Object.keys(prev).length ? prev : kept
        })
        if (arrived.length === 0) return
        const working =
            front !== null &&
            (stateOf(front.key).working ||
                Boolean(frontRef.current?.contains(document.activeElement)))
        if (working) {
            setFresh((prev) => new Set([...prev, ...arrived]))
            return
        }
        const first = ordered.find((entry) => arrived.includes(entry.key))
        if (first) {
            setFrontKey(first.key)
            setArrival("open")
        }
        // `front` and the states are read at the moment a request arrives, on purpose.
    }, [ordered])

    // A timer, not animationend: under reduced motion the edge has no animation to end.
    useEffect(() => {
        if (fresh.size === 0) return
        const settled = [...fresh]
        const timer = setTimeout(() => {
            setFresh((prev) => new Set([...prev].filter((key) => !settled.includes(key))))
        }, FRESH_MS)
        return () => clearTimeout(timer)
    }, [fresh])

    const frontKeyNow = front?.key ?? null
    useEffect(() => {
        onFrontChange?.(frontKeyNow)
    }, [frontKeyNow, onFrontChange])

    const bringForward = useCallback(
        (key: string) => {
            if (key === frontKeyNow) return
            setRisen(null)
            setFresh((prev) => {
                if (!prev.has(key)) return prev
                const next = new Set(prev)
                next.delete(key)
                return next
            })
            setFrontKey(key)
            setArrival("swap")
        },
        [frontKeyNow],
    )
    useImperativeHandle(ref, () => ({bringForward}), [bringForward])

    // ⌥↓ / ⌥↑ cycle the waiting docks, from anywhere in this conversation.
    useEffect(() => {
        if (waiting.length < 2) return
        const onKeyDown = (event: KeyboardEvent) => {
            if (!event.altKey || event.metaKey || event.ctrlKey) return
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
            const root = frontRef.current
            if (!root || event.defaultPrevented || isOverlayOpen() || !isOnScreen(root)) return
            if (ownsKeys && !ownsKeys(root)) return
            event.preventDefault()
            const at = Math.max(
                0,
                waiting.findIndex((entry) => entry.key === frontKeyNow),
            )
            const step = event.key === "ArrowDown" ? 1 : -1
            bringForward(waiting[(at + step + waiting.length) % waiting.length].key)
        }
        document.addEventListener("keydown", onKeyDown)
        return () => document.removeEventListener("keydown", onKeyDown)
    })

    const focusAfterAnswer = useRef(false)
    const answer = useCallback(
        (entry: DockEntry) =>
            async (run: () => unknown, options: DockAnswerOptions): Promise<boolean> => {
                // Read now: the fold makes the dock inert, which drops the focus to the page.
                focusAfterAnswer.current = Boolean(
                    frontRef.current?.contains(document.activeElement),
                )
                if (options.busy) patch(entry.key, {busy: true, failure: null})
                else
                    patch(entry.key, {phase: reducedMotion() ? "folded" : "folding", failure: null})
                try {
                    const result = await run()
                    if (result === false) throw new Error(options.failureText ?? "")
                    setAnnouncement(
                        t("chat.dock.outcome", {outcome: options.outcome, name: entry.name}),
                    )
                    // The fold runs to its end; a busy fallback closes now.
                    patch(entry.key, options.busy ? {phase: "folded", busy: false} : {busy: false})
                    return true
                } catch (error) {
                    const message =
                        options.failureText ||
                        (error instanceof Error && error.message) ||
                        t("chat.dock.answerFailed")
                    focusAfterAnswer.current = false
                    patch(entry.key, {phase: "open", busy: false, failure: message})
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

    const slots = useMemo(() => {
        const map = new Map<string, DockSlot>()
        for (const entry of ordered) {
            const state = stateOf(entry.key)
            map.set(entry.key, {
                key: entry.key,
                name: entry.name,
                status: entry.status,
                front: entry.key === front?.key && state.phase === "open",
                arrival: entry.key === front?.key ? arrival : "none",
                busy: state.busy,
                failure: state.failure,
                answer: answer(entry),
                setWorking: (working) => {
                    if (stateOf(entry.key).working !== working) patch(entry.key, {working})
                },
                setActivity: (activity) => {
                    if (stateOf(entry.key).activity !== activity) patch(entry.key, {activity})
                },
                ownsKeys: ownsKeys ?? (() => true),
            })
        }
        return map
        // `stateOf` reads `states`, which is a dependency.
    }, [ordered, states, front?.key, arrival, answer, patch, ownsKeys])

    const shownNow =
        front && stateOf(front.key).phase === "open"
            ? {entry: front, slot: slots.get(front.key)!}
            : null
    useEffect(() => {
        shownBefore.current = shownNow
    })

    if (ordered.length === 0 && !leaving) return null

    const behind = waiting.filter((entry) => entry.key !== front?.key)
    const edges = phone ? behind.slice(0, PHONE_EDGES) : behind

    return (
        // The docks' key hints and segments carry their own tooltips, in every host.
        <TooltipProvider>
            <div className="relative shrink-0" data-dock-stack>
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
                    <div className="pointer-events-none absolute inset-x-0 top-0 z-10">
                        {edges.map((entry, index) => {
                            const depth = index + 1
                            // On a phone the first edge is always risen: touch has no hover.
                            const isFresh = fresh.has(entry.key)
                            const up = risen === entry.key || isFresh || (phone && index === 0)
                            const activity = stateOf(entry.key).activity
                            const top = up ? -EDGE_RISEN : -EDGE_STEP * depth
                            const inset = up ? EDGE_INSET : EDGE_INSET * depth
                            return (
                                <button
                                    key={entry.key}
                                    type="button"
                                    aria-label={t("chat.dock.bringForward", {
                                        name: entry.name,
                                        status: entry.status,
                                    })}
                                    onMouseEnter={() => setRisen(entry.key)}
                                    onMouseLeave={() => setRisen(null)}
                                    onFocus={() => setRisen(entry.key)}
                                    onBlur={() => setRisen(null)}
                                    onClick={() => bringForward(entry.key)}
                                    className={cn(
                                        "pointer-events-auto absolute box-border flex cursor-pointer items-start overflow-hidden rounded-t-lg border border-b-0 border-solid border-border bg-background px-3 pt-1.5 text-left font-[inherit] focus-ring",
                                        "transition-[top,height,left,right] duration-base ease-out motion-reduce:transition-none",
                                    )}
                                    style={{
                                        top,
                                        // The edge reaches down to the front dock's top border.
                                        height: -top + 1,
                                        left: inset,
                                        right: inset,
                                        zIndex: up ? edges.length + 1 : edges.length - index,
                                    }}
                                >
                                    <span
                                        aria-hidden
                                        className={cn(
                                            "flex min-w-0 flex-1 items-center gap-2 text-meta text-foreground transition-opacity duration-fast motion-reduce:transition-none",
                                            up ? "opacity-100" : "opacity-0",
                                        )}
                                    >
                                        {isFresh ? (
                                            <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                                        ) : null}
                                        <span className="flex shrink-0">{entry.mark}</span>
                                        <span className="min-w-0 truncate text-body font-medium leading-5">
                                            {entry.name}
                                        </span>
                                        {activity ? (
                                            <span className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
                                                <Spinner size="small" />
                                                {activity}
                                            </span>
                                        ) : (
                                            <Badge className="ml-auto shrink-0">
                                                {entry.status}
                                            </Badge>
                                        )}
                                    </span>
                                </button>
                            )
                        })}
                    </div>
                ) : null}
                {ordered.map((entry) => {
                    const state = stateOf(entry.key)
                    const isFront = entry.key === front?.key
                    return (
                        <div
                            key={entry.key}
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
                                if (state.phase === "folding") patch(entry.key, {phase: "folded"})
                            }}
                        >
                            <DockSlotContext.Provider value={slots.get(entry.key) ?? null}>
                                {entry.render()}
                            </DockSlotContext.Provider>
                        </div>
                    )
                })}
                {/* The outcome of a closed dock ("Approved: Slack"); the dock itself is gone. */}
                <p role="status" aria-live="polite" className="sr-only">
                    {announcement}
                </p>
            </div>
        </TooltipProvider>
    )
})
