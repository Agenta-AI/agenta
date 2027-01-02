import {useCallback, useEffect, useId, useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {HeightCollapse} from "@agenta/ui/layout"
import {SkeletonBlock} from "@agenta/ui/ui"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {getMessageTraceId, PHONE_MESSAGE} from "../assets"
import {useSessionTurnFooter} from "../hooks/useSessionTurnFooter"
import {
    fileChanges,
    getAnswerTurnId,
    turnBlocks,
    type ConversationRun,
    type TurnViewModel,
} from "../model"
import {activityFoldKey, expandedValueAtomFamily, setExpandedAtom, toolRowKey} from "../state"
import {useTurnStageSince} from "../state/turnClock"

import {AttachmentChips} from "./AttachmentChips"
import {ChangedFiles, ResultMentionsProvider} from "./changes"
import {describeRunFailure} from "./failure"
import {useTranscriptFeatures} from "./features"
import {useChildSessions, useTranscriptHost} from "./host"
import {messageFiles} from "./messageFiles"
import {RunLine} from "./RunLine"
import {SuggestedReplies} from "./SuggestedReplies"
import {StoppedCallContext, Timeline, ToolStepWords} from "./timeline"
import {TurnEnd} from "./TurnEnd"
import {TurnFrame} from "./TurnFrame"
import {TurnSlot} from "./TurnSlot"
import {TurnTexts} from "./TurnTexts"
import {useToolTimes} from "./useToolTimes"
import {useTurnState} from "./useTurnState"

/** The timeline's last step reads the same whichever ways out the page can offer. */
const NO_WAYS = {providers: false, buyCredits: false, plans: false, editKeys: false}

const NO_TRACES: readonly string[] = []
const NO_PARTS: TurnViewModel["message"]["parts"] = []

export interface AgentTurnProps {
    /** Null before the run's first part: the same turn then fills in, so nothing is drawn twice. */
    turn: TurnViewModel | null
    run: ConversationRun
    /** Keys the clock and the timeline to the run. */
    runId: string
    runStartedAt?: number
    last: boolean
    arrives: boolean
}

/** One agent turn: the run line and its timeline, the words, what it came to, and the 24px slot. */
export const AgentTurn = ({turn, run, runId, runStartedAt, last, arrives}: AgentTurnProps) => {
    const t = useT(chatTranscriptCatalog)
    const features = useTranscriptFeatures()
    const host = useTranscriptHost()
    const {sessionId, onClientToolOutput, onRewind, traces} = host
    const {
        NextSteps,
        RunFailure,
        AgentChanges,
        ClientTool,
        McpNotice,
        Files = AttachmentChips,
    } = host.parts
    const {activity, signal, open, failure, silent, tracing, cut, watched} = useTurnState({
        turn,
        run,
        sessionId,
        readTrace: traces?.read,
    })
    const {steps, messages} = activity
    const parts = turn?.message.parts ?? NO_PARTS
    // The sessions this turn started; each row sits where the agent started it.
    const childSessions = useChildSessions()
    const blocks = useMemo(
        () =>
            turnBlocks({
                items: turn?.items ?? [],
                messages,
                rows: features.childSessions ? (childSessions?.startedBy(parts) ?? []) : [],
            }),
        [turn?.items, messages, parts, childSessions, features.childSessions],
    )
    const openTrace = traces?.open

    const traceId = turn ? getMessageTraceId(turn.message) : undefined
    const sessionTurn = useSessionTurnFooter({
        sessionId: host.readsTurns ? sessionId : "",
        traceId,
    })
    const stageSince = useTurnStageSince(open ? sessionId : "")
    // Debug mode: the trace button, every step, and their data as JSON.
    const inspecting = useAtomValue(playgroundInspectorEnabledAtom)

    const streamedHere = useRef(false)
    if (turn?.isStreamingTurn) streamedHere.current = true

    const regionId = useId()
    const foldKey = activityFoldKey(runId)
    const expanded = useAtomValue(expandedValueAtomFamily(foldKey)) ?? false
    const setExpanded = useSetAtom(setExpandedAtom)
    // A run the reader watched folds its steps away when it ends; a later click opens them again.
    const wasOpen = useRef(open)
    useEffect(() => {
        if (wasOpen.current && !open) {
            // The steps close under the focus: the run line that opens them takes it.
            if (document.getElementById(regionId)?.contains(document.activeElement))
                document
                    .querySelector<HTMLElement>(`[aria-controls="${CSS.escape(regionId)}"]`)
                    ?.focus({preventScroll: true})
            setExpanded({key: foldKey, value: false})
        }
        wasOpen.current = open
    }, [open, foldKey, setExpanded, regionId])

    const onRetry = useMemo(
        () => (turn && last && onRewind ? () => onRewind(turn) : undefined),
        [turn, last, onRewind],
    )
    const failed = useMemo(() => (failure ? {...failure, onRetry} : null), [failure, onRetry])
    const failedView = failed ? describeRunFailure({...failed, can: NO_WAYS}) : null

    const renderClientTool = useCallback(
        (part: ToolUIPart) =>
            ClientTool && onClientToolOutput ? (
                <ClientTool part={part} parts={parts} onOutput={onClientToolOutput} />
            ) : null,
        [ClientTool, onClientToolOutput, parts],
    )

    const items = turn?.items
    const files = useMemo(() => messageFiles(items ?? []), [items])
    const notices = useMemo(
        () => (items ?? []).flatMap((item) => (item.kind === "mcpNotice" ? [item.notice] : [])),
        [items],
    )
    // Read once the run is over: a half-written change is not a change yet.
    const changes = useMemo(
        () => (open || !features.changeCards ? [] : fileChanges(parts)),
        [open, features.changeCards, parts],
    )
    const answers = useMemo(
        () => (open ? [] : messages.map((message) => message.part.text)),
        [open, messages],
    )
    const answer = messages.map((message) => message.part.text).join("\n")
    // Thoughts kept by a run cut short are not an answer: nothing to copy or rate.
    const written = messages
        .filter((message) => message.role === "answer")
        .map((message) => message.part.text)
        .join("\n")
        .trim()

    const afterAnswer = Boolean(written)
    const failureShown = useMemo(
        () => (failed ? {...failed, afterAnswer} : null),
        [failed, afterAnswer],
    )
    const turnId = turn ? getAnswerTurnId(turn) : null
    // A run cut short with no answer, or a run that failed before it did anything, left nothing to
    // copy or rate. A run the reader's message cut short is not whole: never rated.
    const empty =
        cut === "message" || (!written && (cut !== null || (Boolean(failed) && !activity.worked)))

    const {line, slot} = signal
    const hasTimeline = features.timeline && (steps.length > 0 || Boolean(failedView?.detail))
    const showTimeline = hasTimeline && expanded
    // A finished run of one step is titled by it, and opening the title opens the step.
    // A run cut short is titled by its one step only when the cut fell on that step.
    const lone =
        !open &&
        steps.length === 1 &&
        steps[0].kind === "tool" &&
        !failedView?.detail &&
        (cut === null || steps[0].part.toolCallId === activity.cut)
            ? steps[0]
            : null
    // The steps are built on the first open; they stay after it, so closing moves.
    const [everOpen, setEverOpen] = useState(showTimeline)
    if (showTimeline && !everOpen) setEverOpen(true)
    const times = useToolTimes(turn?.traceIds ?? NO_TRACES, traces, everOpen && !open)
    const fromHeader = line !== null && line.mark.kind !== "none"
    const cutCall = useMemo(
        () => (cut && activity.cut ? {id: activity.cut, by: cut} : null),
        [cut, activity.cut],
    )

    const suggestedReplies = (shown?: readonly string[]) =>
        turn && last && !open && !failed && cut === null ? (
            <SuggestedReplies items={turn.items} shown={shown} />
        ) : null

    return (
        <TurnFrame from="agent" arrives={arrives} live={last} watched={watched}>
            <StoppedCallContext.Provider value={cutCall}>
                {line ? (
                    <div className="-mb-0.5 min-w-0">
                        <RunLine
                            signal={line}
                            clock={{
                                clockId: runId,
                                open: open && run.kind !== "held",
                                parked: run.kind === "waiting",
                                hasSteps: activity.worked || messages.length > 0,
                                hadGate: turn?.hadGate ?? false,
                                streamedHere: streamedHere.current,
                                runStartedAt,
                                sessionTurnStartedAt: sessionTurn.startedAt,
                                sessionTurnDurationMs: sessionTurn.figures?.durationMs,
                            }}
                            pending={sessionTurn.pending && !watched}
                            files={changes.length}
                            title={
                                lone ? (
                                    <ToolStepWords
                                        part={lone.part}
                                        later={lone.later}
                                        files={lone.files}
                                    />
                                ) : undefined
                            }
                            open={showTimeline}
                            controls={regionId}
                            onToggle={
                                hasTimeline && line.toggles
                                    ? () => {
                                          if (lone && !expanded)
                                              setExpanded({
                                                  key: toolRowKey(lone.part.toolCallId),
                                                  value: true,
                                              })
                                          setExpanded({key: foldKey, value: !expanded})
                                      }
                                    : undefined
                            }
                        />
                        {hasTimeline ? (
                            <div id={regionId}>
                                <HeightCollapse open={showTimeline} fold>
                                    {everOpen ? (
                                        <div className="pb-2.5 pt-3">
                                            <Timeline
                                                steps={steps}
                                                times={times}
                                                live={open}
                                                open={showTimeline}
                                                fromHeader={fromHeader}
                                                debug={inspecting}
                                                failureDetail={failedView?.detail}
                                                renderClientTool={renderClientTool}
                                            />
                                        </div>
                                    ) : null}
                                </HeightCollapse>
                            </div>
                        ) : null}
                    </div>
                ) : null}
                {turn ? (
                    <ResultMentionsProvider answer={answer}>
                        {files.length ? <Files files={files} align="start" /> : null}
                        {blocks.length ? (
                            <TurnTexts
                                turn={turn}
                                blocks={blocks}
                                open={open}
                                quotable={features.quoteReply && !open}
                            />
                        ) : null}
                        <TurnEnd>
                            {McpNotice && notices.length ? <McpNotice notices={notices} /> : null}
                        </TurnEnd>
                        {features.changeCards ? (
                            <TurnEnd>
                                <ChangedFiles
                                    messageId={runId}
                                    changes={changes}
                                    answers={answers}
                                />
                                <AgentChanges parts={parts} finished={!open} latest={last} />
                            </TurnEnd>
                        ) : null}
                        <TurnEnd>
                            {failureShown ? <RunFailure failure={failureShown} /> : null}
                            {silent && tracing ? (
                                <div aria-hidden className="flex h-5.5 items-center">
                                    <SkeletonBlock active className="h-3 w-56 rounded-control-sm" />
                                </div>
                            ) : silent ? (
                                <p
                                    className={`m-0 text-body text-muted-foreground ${PHONE_MESSAGE}`}
                                >
                                    {t("chat.transcript.noReply")}
                                </p>
                            ) : null}
                        </TurnEnd>
                        {NextSteps && !open ? (
                            <NextSteps parts={parts}>{suggestedReplies}</NextSteps>
                        ) : (
                            suggestedReplies()
                        )}
                    </ResultMentionsProvider>
                ) : null}
                <TurnSlot
                    signal={slot}
                    since={runStartedAt ?? stageSince}
                    meta={{
                        messageId: turn?.message.id ?? runId,
                        startedAt: sessionTurn.startedAt,
                        timePending: sessionTurn.pending && !watched,
                        // A run that failed before it did anything spent nothing worth a figure.
                        figures: failed && !activity.worked ? undefined : sessionTurn.figures,
                        copyText:
                            written ||
                            (activity.worked ? failedView?.paragraphs.join("\n\n") : undefined),
                        // Run again is for a run that failed or gave no reply. A run the reader cut
                        // short has none: rewinding their message does the same, and a message
                        // that cut it is already the next try.
                        onRetry: failedView?.onRetry ?? (silent ? onRetry : undefined),
                        // Rewinding the last turn runs the current one again: nothing to go back to.
                        onRewind:
                            turn && onRewind && !last && cut === null
                                ? () => onRewind(turn)
                                : undefined,
                        onViewTrace:
                            inspecting && traceId && openTrace
                                ? () => openTrace(traceId)
                                : undefined,
                        feedback: turnId && !empty ? {sessionId, turnId} : null,
                        // A run the reader's message cut short keeps its line in view, above that message.
                        always: last || inspecting || cut === "message",
                    }}
                />
            </StoppedCallContext.Provider>
        </TurnFrame>
    )
}
