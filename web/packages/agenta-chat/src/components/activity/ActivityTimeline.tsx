import {useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from "react"

import {createT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import {AgentActivityDots, type AgentActivityFormat} from "@agenta/ui/components/presentational"
import {HeightCollapse} from "@agenta/ui/layout"
import {FileText} from "@phosphor-icons/react"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"
import {useReducedMotion} from "motion/react"
import {createPortal} from "react-dom"

import {stageWords} from "../../assets/startupPhases"
import {useAgentDisplayName} from "../../hooks/useAgentDisplayName"
import {useHeldFor} from "../../hooks/useHeldFor"
import {useRevealed} from "../../hooks/useRevealed"
import {useStageWord} from "../../hooks/useStageWord"
import {formatElapsed, useTurnClock} from "../../hooks/useTurnClock"
import {
    activityFiles,
    currentStep,
    hasLiveStep,
    parseTraceTime,
    partToolName,
    type ActivityStep,
} from "../../model"
import {toolHadApproval} from "../../model/approvals"
import {resolveToolDisplay} from "../../skin"
import type {ActivityIcon} from "../../skin/types"
import {activityFoldKey, expandedValueAtomFamily, setExpandedAtom} from "../../state"
import {turnSpanAtomFamily, useTurnStage, useTurnStageSince} from "../../state/turnClock"
import RevealCollapse from "../RevealCollapse"

import {ActivityClientStep} from "./ActivityClientStep"
import {ActivityNode, StepCaret, WaitingGlyph, type WaitingKind} from "./activityIcons"
import {ActivityThoughtStep} from "./ActivityThoughtStep"
import {ActivityToolStep} from "./ActivityToolStep"

const ROW_PX = 22

const SHIMMER_CLASS =
    "bg-[linear-gradient(90deg,var(--muted-foreground)_0%,var(--foreground)_45%,var(--muted-foreground)_90%)] bg-clip-text motion-safe:animate-text-shimmer motion-safe:bg-[length:200%_100%] motion-safe:text-transparent"

const SWAP_MS = 150
const SWAP_EASE = "ease-in-out"
const SWAP_Y = 4
const SWAP_BLUR = 2

/** The nearest ancestor that scrolls on the y axis; null when the page itself scrolls. */
const scrollParent = (el: HTMLElement): HTMLElement | null => {
    for (let node = el.parentElement; node; node = node.parentElement) {
        const {overflowY} = getComputedStyle(node)
        if (overflowY === "auto" || overflowY === "scroll") return node
    }
    return null
}

/** True once no pixel of `el` shows: it sits wholly above its scroller's top edge. */
const useScrolledAbove = (el: HTMLElement | null, watch: boolean): boolean => {
    const [above, setAbove] = useState(false)
    useEffect(() => {
        if (!el || !watch || typeof IntersectionObserver === "undefined") return
        const observer = new IntersectionObserver(
            ([entry]) => {
                const top = entry.rootBounds?.top ?? 0
                setAbove(!entry.isIntersecting && entry.boundingClientRect.bottom <= top)
            },
            {root: scrollParent(el)},
        )
        observer.observe(el)
        return () => observer.disconnect()
    }, [el, watch])
    return watch && above
}

/** The live words at the turn's end; they fade in so the hand-over from the header reads as one line. */
const TailLine = ({line, awaiting}: {line: LiveLine; awaiting: boolean}) => {
    const reduced = useReducedMotion()
    const ref = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const el = ref.current
        if (reduced || !el || typeof el.animate !== "function") return
        el.animate([{opacity: 0}, {opacity: 1}], {duration: SWAP_MS, easing: SWAP_EASE})
    }, [reduced])
    return (
        <div ref={ref} className="flex min-w-0 text-label text-muted-foreground">
            {awaiting ? (
                <span style={{lineHeight: `${ROW_PX}px`}}>{line.text}</span>
            ) : (
                <SwapLabel text={line.text} shimmer />
            )}
        </div>
    )
}

/** The live line: a verb change lifts the old words out (up, fade, blur), swaps, then settles the
 * new ones in from just below while the box eases to their width. A change that lands mid-swap
 * waits for it, so the outgoing words always finish leaving. */
const SwapLabel = ({
    text,
    suffix = "",
    shimmer = false,
}: {
    text: string
    /** The clock, riding inside the eased box; tabular digits keep a tick from moving anything. */
    suffix?: string
    /** A light sweep over the words, for the line at the turn's end. */
    shimmer?: boolean
}) => {
    const reduced = useReducedMotion()
    const [shown, setShown] = useState(text)
    // Bumped per swap so the enter runs even when the words end up the same as before.
    const [swapCount, setSwapCount] = useState(0)
    const targetRef = useRef(text)
    const busyRef = useRef(false)
    const boxRef = useRef<HTMLSpanElement>(null)
    const wordsRef = useRef<HTMLSpanElement>(null)
    const enterRef = useRef(false)
    const exitRef = useRef<Animation | null>(null)

    // Exit the current words; the enter runs from the layout effect once the new ones are laid out.
    const swap = () => {
        const words = wordsRef.current
        const box = boxRef.current
        if (!words || !box || typeof words.animate !== "function") {
            setShown(targetRef.current)
            return
        }
        busyRef.current = true
        box.style.width = `${box.offsetWidth}px`
        const exit = words.animate(
            [
                {transform: "translateY(0)", opacity: 1, filter: "blur(0)"},
                {transform: `translateY(-${SWAP_Y}px)`, opacity: 0, filter: `blur(${SWAP_BLUR}px)`},
            ],
            {duration: SWAP_MS, easing: SWAP_EASE, fill: "forwards"},
        )
        exitRef.current = exit
        exit.finished
            .then(() => {
                enterRef.current = true
                setShown(targetRef.current)
                setSwapCount((count) => count + 1)
            })
            .catch(() => undefined)
    }

    useLayoutEffect(() => {
        targetRef.current = text
        if (text === shown || busyRef.current) return
        if (reduced) {
            setShown(text)
            return
        }
        swap()
    }, [text, shown, reduced])

    // The new words are in the DOM: ease the box to their width and settle them in from below.
    useLayoutEffect(() => {
        const words = wordsRef.current
        const box = boxRef.current
        if (!enterRef.current || !words || !box) return
        enterRef.current = false
        // The held exit frame hands over to the enter in the same paint.
        exitRef.current?.cancel()
        exitRef.current = null
        const before = parseFloat(box.style.width)
        box.style.width = ""
        const after = box.offsetWidth
        if (before && before !== after) {
            box.style.width = `${after}px`
            box.animate([{width: `${before}px`}, {width: `${after}px`}], {
                duration: SWAP_MS,
                easing: SWAP_EASE,
            })
        }
        const enter = words.animate(
            [
                {transform: `translateY(${SWAP_Y}px)`, opacity: 0, filter: `blur(${SWAP_BLUR}px)`},
                {transform: "translateY(0)", opacity: 1, filter: "blur(0)"},
            ],
            {duration: SWAP_MS, easing: SWAP_EASE},
        )
        enter.finished
            .then(() => {
                box.style.width = ""
                busyRef.current = false
                // Something else arrived while we were swapping: go again.
                if (targetRef.current !== shown) swap()
            })
            .catch(() => undefined)
    }, [shown, swapCount])

    return (
        <span
            ref={boxRef}
            className="flex max-w-[min(60vw,28ch)] shrink-0 items-center overflow-hidden"
            style={{height: ROW_PX}}
            aria-live="polite"
            title={text}
        >
            <span
                ref={wordsRef}
                className={`block min-w-0 truncate ${shimmer ? SHIMMER_CLASS : ""}`}
                style={{height: ROW_PX, lineHeight: `${ROW_PX}px`}}
            >
                {shown}
            </span>
            {/* `pre`: the leading space would otherwise collapse at the flex item's start. */}
            <span className="shrink-0 whitespace-pre text-muted-foreground tabular-nums">
                {suffix}
            </span>
        </span>
    )
}

/** A step arriving live unfolds in (height, rise, fade); the gap is its own padding so it unfolds too. */
const StepReveal = ({
    animate,
    first,
    children,
}: {
    animate: boolean
    first: boolean
    children: ReactNode
}) => {
    const shown = useRevealed(animate)
    return (
        <HeightCollapse open={shown} animate={animate} slideY={4}>
            <div
                className={`transition-opacity duration-[var(--duration-base)] ease-out ${first ? "" : "pt-3"} ${
                    shown ? "opacity-100" : "opacity-0"
                }`}
            >
                {children}
            </div>
        </HeightCollapse>
    )
}

/** What the run is parked on, by the last step still open: a gate, or a client tool's ask. */
const waitingKind = (steps: ActivityStep[]): WaitingKind => {
    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i]
        if (step.kind === "thought") continue
        const state = step.part.state as string
        if (state.startsWith("output-")) continue
        if (step.kind === "client") {
            const {icon} = resolveToolDisplay(partToolName(step.part))
            return icon === "ask" || icon === "connect" || icon === "secret" ? icon : "approval"
        }
        if (state === "approval-requested") return "approval"
    }
    return "approval"
}

/** A step that paused the run to wait on user input or approval. */
const stepHadGate = (step: ActivityStep): boolean =>
    step.kind === "client" || (step.kind === "tool" && toolHadApproval(step.part))

/** The last step of the agent's own: a settled ask's verb must not hold the line. */
const lastAgentStep = (steps: ActivityStep[]): ActivityStep | null => {
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i].kind !== "client") return steps[i]
    return null
}

/** How long a settled step's verb bridges the gap before the line reads "Working". */
const VERB_HOLD_MS = 2500

/** The dots' motion for a step's glyph; anything unlisted reads as a plain tool call. */
const ICON_FORMAT: Partial<Record<ActivityIcon, AgentActivityFormat>> = {
    "file-search": "searching",
    "web-search": "searching",
    "web-fetch": "searching",
    "tool-search": "searching",
    subtask: "subagents",
    agent: "subagents",
    "task-list": "planning",
    test: "evaluating",
    runs: "evaluating",
    annotation: "evaluating",
    "file-write": "writing",
}

interface LiveLine {
    text: string
    format: AgentActivityFormat
}

/** What the collapsed line narrates for a step, in words and in the dots' motion. */
const tNow = createT(chatActivityCatalog)

/** The English words `stageWords` hands out, by the catalog key that says them in any language. */
const STAGE_WORD_KEYS = {
    Working: "chat.activity.working",
    Thinking: "chat.activity.thinking",
    "Still working": "chat.activity.stillWorking",
    Sending: "chat.activity.sending",
    "Getting things ready": "chat.activity.gettingReady",
    "Starting the sandbox": "chat.activity.startingSandbox",
    "Setting up the environment": "chat.activity.settingUpEnvironment",
    "Loading details": "chat.activity.loadingDetails",
    "Preparing the workspace": "chat.activity.preparingWorkspace",
    "Almost there": "chat.activity.almostThere",
    "Opening the agent session": "chat.activity.openingSession",
    "Starting the agent": "chat.activity.startingAgent",
    "Still starting up": "chat.activity.stillStarting",
} as const

const stageWordText = (word: string): string =>
    Object.hasOwn(STAGE_WORD_KEYS, word)
        ? tNow(STAGE_WORD_KEYS[word as keyof typeof STAGE_WORD_KEYS])
        : word

const stepDisplay = (step: ActivityStep & {part: ToolUIPart}, agentName?: string) =>
    resolveToolDisplay(
        partToolName(step.part),
        (step.part as {input?: unknown}).input,
        undefined,
        undefined,
        agentName,
    )

/** `agentName` names the agent the step's call names by its slug or id, once looked up. */
const liveStep = (step: ActivityStep, agentName?: string): LiveLine => {
    if (step.kind === "thought") return {text: tNow("chat.activity.thinking"), format: "thinking"}
    // Reached only once the wait is over, so a gate still `approval-requested` here was just answered.
    const display = stepDisplay(step, agentName)
    return {text: display.activity.running, format: ICON_FORMAT[display.icon] ?? "tool"}
}

export interface ActivityTimelineProps {
    messageId: string
    /** Keys the clock and the fold's open state; a host passes `runKey` so the placeholder's carry over. */
    clockId?: string
    steps: ActivityStep[]
    /** This turn is the one being generated. */
    streaming: boolean
    /** The answer has begun: the fold settles even though the turn is still streaming. */
    answerStarted: boolean
    /** The agent is writing a message right now. */
    writing?: boolean
    /** The session whose turn stage the line narrates until the first step. */
    sessionId?: string
    /** The run is parked on the reader (a question, a connect). */
    waitingOnUser?: boolean
    /** The ask was answered here and the transcript still carries it: the line reads as work. */
    resuming?: boolean
    /** Gate history from the full turn, including tools hidden or merged in the activity steps. */
    hadGate?: boolean
    /** When the session turn started (ISO): the start of a run this tab met mid-flight. */
    sessionTurnStartedAt?: string | null
    /** The session turn's duration, from its start to its end: once settled, ungated turns use it. */
    sessionTurnDurationMs?: number
    /** This tab streamed the run itself, so its first step is the start. False for a run found
     * already in progress, whose start has to come from the session turn. Defaults to true: a
     * caller that cannot tell is a caller whose turn began here. */
    streamedHere?: boolean
    /** When the server saved the user message that opened this run (ms). */
    runStartedAt?: number
    /** Renders a client tool's widget in its step; absent on a read-only host. */
    renderClientTool?: (part: ToolUIPart) => ReactNode
    /** The run failed: the header names it and the server's raw text is the fold's last step. */
    failure?: ActivityFailure
    /** Who answered, on the header's row before the line ("Builder · Worked for 10 s"). */
    leading?: ReactNode
    /** After a settled line, as " · TEXT" ("Worked for 57 s · 3 tool calls"). */
    trailing?: ReactNode
    /** Where the live line goes at the turn's end, once the header has scrolled out of view. */
    tailTarget?: HTMLElement | null
}

export interface ActivityFailure {
    /** The short name of what happened, shown in the header: "Run stopped". */
    label: string
    /** The server's text as it came. Absent when the message already shows all of it. */
    detail?: string | null
}

/** The turn's work, folded: a live verb or "Worked for 11s" over a timeline of steps. */
export const ActivityTimeline = ({
    messageId,
    clockId = messageId,
    steps,
    streaming,
    answerStarted,
    writing = false,
    sessionId,
    waitingOnUser = false,
    resuming = false,
    hadGate: recordedGate = false,
    sessionTurnStartedAt,
    sessionTurnDurationMs,
    streamedHere = true,
    runStartedAt,
    renderClientTool,
    failure,
    leading,
    trailing,
    tailTarget,
}: ActivityTimelineProps) => {
    // Any turn can cold start: a parked environment outlives an idle gap by minutes at most.
    const stage = useTurnStage(streaming && sessionId ? sessionId : "")
    const stageSince = useTurnStageSince(streaming && sessionId ? sessionId : "")
    const current = currentStep(steps)
    const awaiting =
        !resuming &&
        (waitingOnUser ||
            (current?.kind === "tool" && (current.part.state as string) === "approval-requested"))
    // Without `resuming` a parked client tool (never a live step) would read "Worked for …" here.
    const live = streaming || hasLiveStep(steps) || resuming
    // A run this tab met mid-flight: it was already going when the tab opened, so there is no local
    // span to count from and the clock would report the age of the TAB, not of the run (#6934). The
    // session turn's start is when the run began — the same source the timestamp beside this line
    // already trusts over first-seen-here. A run this tab streamed from the start needs none of
    // this: its own first step IS the start.
    const metMidFlight = live && !streamedHere
    const span = useAtomValue(turnSpanAtomFamily(clockId))
    // An open clock inherited on mount may have missed a gate while this timeline was absent.
    const inheritedRunningClock = useRef(Boolean(span && span.endedAt === undefined))
    const hadGate = Boolean(
        recordedGate || span?.gated || resuming || waitingOnUser || steps.some(stepHadGate),
    )
    // The saved user row is when the run began: before warm-up and before the first step this tab
    // can see. Only a run streamed here may use it with a gate, because only then were all its
    // pauses counted here.
    const fromSend = runStartedAt !== undefined && (streamedHere || !hadGate)
    const startedAt = fromSend
        ? runStartedAt
        : metMidFlight && !hadGate
          ? parseTraceTime(sessionTurnStartedAt)
          : undefined
    // The clock counts the agent's work: from the run's start, paused while parked on the reader.
    const measured = useTurnClock(clockId, live && !awaiting && steps.length > 0, {
        startedAt,
        seenFromSend: fromSend && streamedHere,
        waitingOnReader: awaiting,
    })
    // A tab that joined later cannot account for earlier waits. A clock already anchored to
    // the session turn's start is also unsafe if gate history arrives after that start was applied.
    const counted =
        hadGate && (!streamedHere || span?.anchored || inheritedRunningClock.current)
            ? null
            : measured
    // A gated session turn's start and end cover the whole run, including the time parked on the
    // user (#7445). When a turn had a gate, only the local clock saw the actual work time; an
    // unclocked turn that had a gate falls back to "Worked" rather than reporting the parked time.
    const recorded = live || hadGate ? null : (sessionTurnDurationMs ?? null)
    const elapsed =
        live || hadGate
            ? counted
            : recorded === null && counted === null
              ? null
              : Math.max(recorded ?? 0, counted ?? 0)
    const files = useMemo(() => activityFiles(steps), [steps])
    // A settled step's verb holds for a beat, then the line reads "Working".
    const idle = useHeldFor(live && !awaiting && !current && steps.length > 0, VERB_HOLD_MS)
    const verbStep = current ?? lastAgentStep(steps)
    const verbAgentName = useAgentDisplayName(
        verbStep && verbStep.kind !== "thought" ? stepDisplay(verbStep).agentRef : undefined,
    )
    // Stage words belong only to the wait before the first step or answer.
    const beforeFirstStep = live && !awaiting && steps.length === 0 && !resuming && !answerStarted
    const stageWord = useStageWord(stageWords(stage), beforeFirstStep, stageSince)
    // The latest step reads live for as long as the run does.
    const liveTail = live && !awaiting
    // Only a step that lands on an already-mounted fold unfolds.
    const mountedRef = useRef(false)
    useEffect(() => {
        mountedRef.current = true
    }, [])

    const key = activityFoldKey(clockId)
    const stored = useAtomValue(expandedValueAtomFamily(key))
    const setExpanded = useSetAtom(setExpandedAtom)
    // Closed by default, even parked on the reader: the header already says what it waits for.
    const open = stored ?? false
    // A fold opened to watch the run folds back once the run ends: the answer is the point now.
    const wasLiveRef = useRef(live)
    useEffect(() => {
        if (wasLiveRef.current && !live && open) setExpanded({key, value: false})
        wasLiveRef.current = live
    }, [live, open, key, setExpanded])

    // A host with a tail slot can take the live words once work has begun.
    const tailReady =
        Boolean(tailTarget) &&
        (live || awaiting) &&
        !beforeFirstStep &&
        (steps.length > 0 || writing)
    const [headerEl, setHeaderEl] = useState<HTMLDivElement | null>(null)
    const headerAbove = useScrolledAbove(headerEl, tailReady)

    // A failure shows only once the run is over: a live line still narrates the work.
    const failed = !live && failure ? failure : null
    // A run parked on the reader still says so, even with no step to fold.
    if (!steps.length && !live && !failed && !awaiting) return null

    const count = steps.length
    const detail = failed?.detail || null
    // Steps, then the failure's own text as the last node on the wire.
    const nodes = count + (detail ? 1 : 0)
    // No clock before the first step.
    const clock =
        elapsed === null || awaiting || !count ? "" : ` · ${formatElapsed(elapsed, {live: true})}`

    // The live words move to the turn's end only once the header has scrolled out of view.
    const tail = tailReady && headerAbove

    let title: ReactNode
    const line: LiveLine | null = !(live || awaiting)
        ? null
        : awaiting
          ? {text: tNow("chat.activity.waitingForYou"), format: "working"}
          : beforeFirstStep
            ? {text: stageWordText(stageWord), format: "working"}
            : resuming && !current
              ? {text: tNow("chat.activity.working"), format: "working"}
              : writing && !current
                ? {text: tNow("chat.activity.answering"), format: "writing"}
                : idle || !verbStep
                  ? {text: tNow("chat.activity.working"), format: "working"}
                  : liveStep(verbStep, verbAgentName)
    if (line) {
        title = <SwapLabel suffix={clock} text={line.text} />
    } else if (failed && !count) {
        // Failed before any step: there is no work to name, only the failure.
        title = <span className="text-destructive">{failed.label}</span>
    } else {
        title =
            elapsed === null
                ? tNow("chat.activity.worked")
                : tNow("chat.activity.workedFor", {time: formatElapsed(elapsed, {live: false})})
        if (failed) {
            title = (
                <>
                    {title}
                    <span className="whitespace-pre text-muted-foreground"> · </span>
                    <span className="text-destructive">{failed.label}</span>
                </>
            )
        }
    }

    return (
        <div className="flex min-w-0 flex-col">
            <div ref={setHeaderEl} className="flex min-w-0 items-center gap-1.5">
                {leading ? (
                    <>
                        <span className="flex shrink-0 items-center gap-1.5 text-label text-muted-foreground">
                            {leading}
                        </span>
                        <span aria-hidden className="shrink-0 text-label text-muted-foreground">
                            ·
                        </span>
                    </>
                ) : null}
                <button
                    type="button"
                    onClick={() => setExpanded({key, value: !open})}
                    // Nothing to open yet (no step, no raw failure): a plain line, not a toggle.
                    disabled={!nodes}
                    aria-expanded={nodes ? open : undefined}
                    className={`focus-ring-inset -ml-1.5 flex w-fit max-w-full min-w-0 cursor-pointer disabled:cursor-default items-center gap-2 rounded-md border-0 bg-transparent px-1.5 py-1.5 text-left text-label text-muted-foreground group/row`}
                >
                    {awaiting ? (
                        <WaitingGlyph kind={waitingKind(steps)} />
                    ) : line ? (
                        <AgentActivityDots format={line.format} />
                    ) : null}
                    <span className="flex min-w-0 items-center whitespace-nowrap transition-colors group-hover/row:text-foreground">
                        {title}
                    </span>
                    {!live && trailing ? (
                        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                            <span>·</span>
                            {trailing}
                        </span>
                    ) : null}
                    {!live && files.length ? (
                        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                            <span>·</span>
                            <FileText size={12} />
                            {tNow("chat.activity.fileCount", {count: files.length})}
                        </span>
                    ) : null}
                    {/* Nothing to open before the first step. */}
                    {nodes ? (
                        <span className="flex shrink-0 text-muted-foreground">
                            <StepCaret open={open} />
                        </span>
                    ) : null}
                </button>
            </div>
            <RevealCollapse open={open}>
                <div className="relative mt-3 mb-1.5 flex flex-col">
                    {/* The wire behind the nodes; one node has nothing to join. */}
                    {nodes > 1 ? (
                        <div
                            aria-hidden
                            className="absolute bottom-3 top-3 w-px bg-border-muted"
                            style={{left: 9.5}}
                        />
                    ) : null}
                    {steps.map((step, i) => (
                        <StepReveal
                            key={step.key}
                            animate={live && mountedRef.current}
                            first={i === 0}
                        >
                            {step.kind === "thought" ? (
                                <ActivityThoughtStep
                                    text={step.text}
                                    streaming={step.streaming}
                                    urgent={i !== steps.length - 1}
                                    live={liveTail && i === steps.length - 1}
                                />
                            ) : step.kind === "client" ? (
                                <ActivityClientStep part={step.part} render={renderClientTool} />
                            ) : (
                                <ActivityToolStep
                                    part={step.part}
                                    files={step.files}
                                    durationMs={step.durationMs}
                                />
                            )}
                        </StepReveal>
                    ))}
                    {detail ? (
                        <div className={`flex min-w-0 items-start gap-2 ${count ? "pt-3" : ""}`}>
                            <ActivityNode icon="platform" state="failed" />
                            <pre className="m-0 max-h-60 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words ag-surface-inset rounded-md px-3 py-2 font-mono text-code text-muted-foreground">
                                {detail}
                            </pre>
                        </div>
                    ) : null}
                </div>
            </RevealCollapse>
            {tail && line && tailTarget
                ? createPortal(<TailLine line={line} awaiting={awaiting} />, tailTarget)
                : null}
        </div>
    )
}
