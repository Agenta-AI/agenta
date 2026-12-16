import {useCallback, useEffect, useId, useMemo, useRef} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {buildRenderMap} from "@agenta/playground/agent-chat"
import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {hasPriorElicitationDegradation} from "@agenta/shared/utils"
import {HeightCollapse} from "@agenta/ui/layout"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {getMessageTraceId} from "../assets"
import {ClientToolPart} from "../clientTools"
import {useSessionTurnFooter} from "../hooks/useSessionTurnFooter"
import {fileChanges, getAnswerTurnId, type ConversationRun, type TurnViewModel} from "../model"
import {activityFoldKey, expandedValueAtomFamily, setExpandedAtom} from "../state"
import {useTurnStageSince} from "../state/turnClock"

import {AttachmentChips} from "./AttachmentChips"
import {ChangedFiles, ResultMentionsProvider} from "./changes"
import {ChildSessionList} from "./ChildSessionList"
import {describeRunFailure} from "./failure"
import {useTranscriptFeatures} from "./features"
import {useTranscriptHost} from "./host"
import {McpNoticeCard} from "./McpNoticeCard"
import {messageFiles} from "./messageFiles"
import {RunLine} from "./RunLine"
import {SuggestedReplies} from "./SuggestedReplies"
import {Timeline} from "./timeline"
import {TurnFrame} from "./TurnFrame"
import {TurnSlot} from "./TurnSlot"
import {TurnTexts} from "./TurnTexts"
import {useTurnState} from "./useTurnState"

/** The timeline's last step reads the same whichever ways out the page can offer. */
const NO_WAYS = {providers: false, buyCredits: false, plans: false, editKeys: false}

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
    const {sessionId, onClientToolOutput, onRewind, onViewTrace} = host
    const {RunFailure, AgentChanges, AfterAnswer, Files = AttachmentChips} = host.parts
    const {activity, signal, open, failure, silent} = useTurnState({
        turn,
        run,
        sessionId,
        readTrace: Boolean(onViewTrace),
    })
    const {steps, messages} = activity
    const parts = turn?.message.parts ?? NO_PARTS

    const traceId = turn ? getMessageTraceId(turn.message) : undefined
    const sessionTurn = useSessionTurnFooter({
        sessionId: host.readsTurns ? sessionId : "",
        traceId,
    })
    const stageSince = useTurnStageSince(open ? sessionId : "")
    const inspecting = useAtomValue(playgroundInspectorEnabledAtom)

    const streamedHere = useRef(false)
    if (turn?.isStreamingTurn) streamedHere.current = true

    const foldKey = activityFoldKey(runId)
    const expanded = useAtomValue(expandedValueAtomFamily(foldKey)) ?? false
    const setExpanded = useSetAtom(setExpandedAtom)
    // A run the reader watched folds its steps away when it ends; a later click opens them again.
    const wasOpen = useRef(open)
    useEffect(() => {
        if (wasOpen.current && !open) setExpanded({key: foldKey, value: false})
        wasOpen.current = open
    }, [open, foldKey, setExpanded])

    const onRetry = useMemo(
        () => (turn && last && onRewind ? () => onRewind(turn) : undefined),
        [turn, last, onRewind],
    )
    const failed = useMemo(() => (failure ? {...failure, onRetry} : null), [failure, onRetry])
    const failedView = failed ? describeRunFailure({...failed, can: NO_WAYS}) : null

    const renderMap = useMemo(() => buildRenderMap([...parts]), [parts])
    const degraded = hasPriorElicitationDegradation(
        parts.flatMap((part) => ("state" in part ? [part] : [])),
    )
    const renderClientTool = useCallback(
        (part: ToolUIPart) =>
            onClientToolOutput ? (
                <ClientToolPart
                    part={part}
                    onOutput={onClientToolOutput}
                    renderMap={renderMap}
                    degradedEarlierInTurn={degraded}
                />
            ) : null,
        [onClientToolOutput, renderMap, degraded],
    )

    const items = turn?.items
    const files = useMemo(() => messageFiles(items ?? []), [items])
    const notices = useMemo(
        () => (items ?? []).flatMap((item) => (item.kind === "mcpNotice" ? [item.notice] : [])),
        [items],
    )
    // Read once the run is over: a half-written change is not a change yet.
    const changes = useMemo(() => (open ? [] : fileChanges(parts)), [open, parts])
    const answers = useMemo(
        () => (open ? [] : messages.map((message) => message.part.text)),
        [open, messages],
    )
    const answer = messages.map((message) => message.part.text).join("\n")

    // An answer present at mount is history; a later one arrived while the reader watched.
    const answerKey = turn && messages.length && !open ? turn.message.id : null
    const mountedWith = useRef(answerKey).current
    const turnId = turn ? getAnswerTurnId(turn) : null

    const regionId = useId()
    const {line, slot} = signal
    const hasTimeline = features.timeline && (steps.length > 0 || Boolean(failedView?.detail))
    const showTimeline = hasTimeline && expanded
    const fromHeader = line !== null && line.mark.kind !== "none"

    return (
        <TurnFrame
            from="agent"
            last={last}
            arrives={arrives}
            live={last}
            arrivedAnswer={last && answerKey !== mountedWith ? answerKey : null}
        >
            {line ? (
                <div className="-mb-0.5 min-w-0">
                    <RunLine
                        signal={line}
                        clock={{
                            clockId: runId,
                            open: open && run.kind !== "held",
                            parked: run.kind === "waiting",
                            hasSteps: steps.length > 0 || messages.length > 0,
                            hadGate: turn?.hadGate ?? false,
                            streamedHere: streamedHere.current,
                            runStartedAt,
                            sessionTurnStartedAt: sessionTurn.startedAt,
                            sessionTurnDurationMs: sessionTurn.figures?.durationMs,
                        }}
                        files={changes.length}
                        open={showTimeline}
                        controls={regionId}
                        onToggle={
                            hasTimeline && line.toggles
                                ? () => setExpanded({key: foldKey, value: !expanded})
                                : undefined
                        }
                    />
                    {hasTimeline ? (
                        <div id={regionId}>
                            <HeightCollapse open={showTimeline}>
                                <div className="pb-2.5 pt-3">
                                    <Timeline
                                        steps={steps}
                                        live={open}
                                        fromHeader={fromHeader}
                                        failureDetail={failedView?.detail}
                                        renderClientTool={renderClientTool}
                                    />
                                </div>
                            </HeightCollapse>
                        </div>
                    ) : null}
                </div>
            ) : null}
            {turn ? (
                <ResultMentionsProvider answer={answer}>
                    {files.length ? <Files files={files} align="start" /> : null}
                    {messages.length ? (
                        <TurnTexts
                            turn={turn}
                            messages={messages}
                            open={open}
                            quotable={features.quoteReply && !open}
                        />
                    ) : null}
                    {notices.length ? <McpNoticeCard notices={notices} /> : null}
                    {features.changeCards ? (
                        <>
                            <ChangedFiles messageId={runId} changes={changes} answers={answers} />
                            <AgentChanges parts={parts} finished={!open} latest={last} />
                        </>
                    ) : null}
                    {features.childSessions ? <ChildSessionList parts={parts} /> : null}
                    {AfterAnswer && !open ? <AfterAnswer parts={parts} /> : null}
                    {failed ? <RunFailure failure={failed} /> : null}
                    {silent ? (
                        <p className="m-0 text-body text-muted-foreground">
                            {t("chat.transcript.noReply")}
                        </p>
                    ) : null}
                    {last && !open && !failed ? <SuggestedReplies items={turn.items} /> : null}
                </ResultMentionsProvider>
            ) : null}
            <TurnSlot
                signal={slot}
                since={runStartedAt ?? stageSince}
                meta={{
                    messageId: turn?.message.id ?? runId,
                    startedAt: sessionTurn.startedAt,
                    timePending: sessionTurn.pending,
                    figures: sessionTurn.figures,
                    copyText: answer.trim() || failedView?.paragraphs.join("\n\n"),
                    onRetry: failedView?.onRetry ?? (silent ? onRetry : undefined),
                    // Rewinding the last turn runs the current one again: nothing to go back to.
                    onRewind: turn && onRewind && !last ? () => onRewind(turn) : undefined,
                    onViewTrace: traceId && onViewTrace ? () => onViewTrace(traceId) : undefined,
                    feedback: turnId ? {sessionId, turnId} : null,
                    always: last || inspecting,
                }}
            />
        </TurnFrame>
    )
}
