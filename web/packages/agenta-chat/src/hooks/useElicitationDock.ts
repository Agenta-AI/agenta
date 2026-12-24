/**
 * The question requests waiting in this chat, as the dock stack lists them: one `QuestionDock`
 * per call. An unrenderable payload never shows: it settles unseen. A call that the transcript
 * says was answered elsewhere stays a short while with `settled: true`, so its dock can say so.
 */
import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {isApprovalLostError} from "@agenta/entities/session"
import {createT} from "@agenta/i18n"
import chatMessagesCatalog from "@agenta/i18n/catalogs/chat.messages"
import {
    buildCancelResult,
    buildDeclineResult,
    buildDegradationErrorText,
    parseElicitationPayload,
    parseSecretRefusal,
} from "@agenta/shared/utils"
import type {UIMessage} from "ai"

import type {ClientToolOutputHandler} from "../clientTools/ClientToolPart"
import {
    getPendingElicitationInteractions,
    hasEarlierElicitationDegradation,
} from "../clientTools/elicitationInteractions"
import type {ClientToolMeta} from "../skin"

import {discardElicitationDraft} from "./useElicitationStepper"
import {requestEnd, useHeldRequests} from "./useHeldRequests"
import {useSettlingIds} from "./useSettlingIds"

/** One empty list, so a dock that is off gives the same value at each update. */
const NONE: never[] = []

const tNow = createT(chatMessagesCatalog)

export interface UseElicitationDockArgs {
    messages: UIMessage[]
    /**
     * False suppresses the dock entirely (still streaming, or the user stopped the run — nothing is
     * really parked). Hosts pass their own gate; the pending set alone can't tell.
     */
    enabled?: boolean
    /** Settle channel. Also how a payload we cannot render reports itself. */
    onOutput?: ClientToolOutputHandler
}

export interface ElicitationDockState {
    /** A question waits: the host lists a dock for each call in `queue`. */
    open: boolean
    /** Every waiting call, front first; one answered elsewhere carries `settled: true`. */
    queue: ClientToolMeta[]
    /**
     * Declines every waiting question from outside the docks: the host calls it when the user
     * sends a chat message instead. Resolves once the writes land; rejects when one fails.
     */
    dismiss: () => Promise<void>
    /** The docks' settle channel: `onOutput` that records the call as in flight. */
    settle: ClientToolOutputHandler
    /** Calls answered here whose transcript rows have not arrived. */
    settlingIds: ReadonlySet<string>
}

/** How long a call answered elsewhere stays: its dock shows the reason for about 2 seconds. */
const LOST_MS = 2400

/** Fully arrived. `input-streaming` and the `{}` input-refresh announce (sdk `vercel/stream.py`)
 * both parse as garbage but are not degradations — settling either kills a working request. */
const payloadArrived = (meta: ClientToolMeta): boolean => {
    if (meta.state !== "input-available") return false
    // The `{}` input-refresh announce (stream.py) is the one shape still worth waiting on. A
    // string, array or null is malformed and will never improve, so let it settle rather than
    // parking the run behind a Skip the user has to find.
    if (typeof meta.input === "object" && meta.input !== null && !Array.isArray(meta.input))
        return Object.keys(meta.input as Record<string, unknown>).length > 0
    return meta.input !== undefined
}

const DEGRADED_RETRY_MS = 3000
/** Tries for a call that the server has no row for: the row can come late, or never. */
const LOST_TRIES = 5

/** The cancel for a repeat bad form. The reader sees it too, so it speaks to both. */
const repeatCancel = (reason: string): Record<string, unknown> =>
    buildCancelResult(
        parseSecretRefusal(reason)
            ? "Forms never carry secrets, so this one was not shown. Request the credential with request_secret."
            : "This form couldn't be shown, so the question continues in chat.",
    ) as unknown as Record<string, unknown>

export const useElicitationDock = ({
    messages,
    enabled = true,
    onOutput,
}: UseElicitationDockArgs): ElicitationDockState => {
    const pending = useMemo(
        () => (enabled ? getPendingElicitationInteractions(messages) : NONE),
        [messages, enabled],
    )
    const degradedEarlierInTurn = useMemo(
        () => (enabled ? hasEarlierElicitationDegradation(messages) : false),
        [messages, enabled],
    )

    const front = pending[0] ?? null

    // An unrenderable payload never shows: the first settles an error, a repeat settles a cancel.
    const degradedRef = useRef(new Set<string>())
    const lostTriesRef = useRef(new Map<string, number>())
    const [retryTick, setRetryTick] = useState(0)
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const unmountedRef = useRef(false)
    useEffect(
        () => () => {
            unmountedRef.current = true
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
        },
        [],
    )
    useEffect(() => {
        if (!front || front.settled || !onOutput) return
        if (!payloadArrived(front) || degradedRef.current.has(front.toolCallId)) return
        const parsed = parseElicitationPayload(front.input)
        if (parsed.ok) return
        const {toolName, toolCallId} = front
        degradedRef.current.add(toolCallId)
        // No card is left to answer, so a write that fails must go out again.
        const retry = () => {
            degradedRef.current.delete(toolCallId)
            if (unmountedRef.current) return
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
            retryTimerRef.current = setTimeout(() => {
                retryTimerRef.current = null
                setRetryTick((tick) => tick + 1)
            }, DEGRADED_RETRY_MS)
        }
        try {
            void Promise.resolve(
                onOutput(
                    degradedEarlierInTurn
                        ? {toolName, toolCallId, output: repeatCancel(parsed.reason)}
                        : {
                              toolName,
                              toolCallId,
                              errorText: buildDegradationErrorText(parsed.reason),
                          },
                ),
            )
                .then((landed) => {
                    if (landed === false) retry()
                })
                .catch((error: unknown) => {
                    if (isApprovalLostError(error)) {
                        const tries = (lostTriesRef.current.get(toolCallId) ?? 0) + 1
                        lostTriesRef.current.set(toolCallId, tries)
                        if (tries >= LOST_TRIES) return
                    }
                    retry()
                })
        } catch {
            retry()
        }
    }, [front, degradedEarlierInTurn, onOutput, retryTick])

    const renderable = useMemo(
        () =>
            pending.filter(
                (meta) => payloadArrived(meta) && parseElicitationPayload(meta.input).ok,
            ),
        [pending],
    )
    const live = useHeldRequests(messages, enabled, renderable)
    const waiting = useMemo(() => {
        const ids = new Set(live.map((meta) => meta.toolCallId))
        return [...live, ...pending.filter((meta) => !ids.has(meta.toolCallId))]
    }, [live, pending])

    // Through a ref: the host calls `dismiss` from a send handler with a stale closure.
    const waitingRef = useRef(waiting)
    waitingRef.current = waiting
    const {
        settlingIds,
        dismissedIds,
        settle,
        dismiss: dismissAll,
    } = useSettlingIds(waiting, onOutput)

    const dismiss = useCallback(async () => {
        const dismissed = await dismissAll(
            waitingRef.current,
            () =>
                buildDeclineResult(
                    "The user sent a chat message instead of answering.",
                ) as unknown as Record<string, unknown>,
            tNow("chat.messages.questionDismissFailed"),
        )
        // Only once they landed: a failed write re-opens the dock, and the cards must find the
        // answers the user had already typed.
        for (const meta of dismissed) discardElicitationDraft(meta.toolCallId)
    }, [dismissAll])

    // A shown call that was answered, but not here, was answered elsewhere.
    const [lost, setLost] = useState<ClientToolMeta[]>([])
    const shownRef = useRef<ClientToolMeta[]>([])
    const lostTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
    useEffect(() => {
        const still = new Set(live.map((meta) => meta.toolCallId))
        const gone = shownRef.current.filter(
            (meta) =>
                !still.has(meta.toolCallId) &&
                !settlingIds.has(meta.toolCallId) &&
                requestEnd(messages, meta.toolCallId) === "answered",
        )
        shownRef.current = live
        if (!enabled || gone.length === 0) return
        const ids = new Set(gone.map((meta) => meta.toolCallId))
        setLost((prev) => [...prev, ...gone.map((meta) => ({...meta, settled: true}))])
        const timer = setTimeout(() => {
            lostTimers.current.delete(timer)
            setLost((prev) => prev.filter((meta) => !ids.has(meta.toolCallId)))
        }, LOST_MS)
        lostTimers.current.add(timer)
    }, [live, messages, settlingIds, enabled])
    useEffect(() => {
        const timers = lostTimers.current
        return () => timers.forEach(clearTimeout)
    }, [])

    const queue = useMemo(() => {
        const ids = new Set(live.map((meta) => meta.toolCallId))
        return [
            ...lost.filter((meta) => !ids.has(meta.toolCallId)),
            ...live.filter((meta) => !dismissedIds.has(meta.toolCallId)),
        ]
    }, [lost, live, dismissedIds])

    return {
        open: queue.length > 0,
        queue,
        dismiss,
        settle,
        settlingIds,
    }
}
