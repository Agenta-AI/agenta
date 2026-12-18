import type {ReactNode} from "react"

import type {TurnFigures} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {nowTickAtom} from "@agenta/shared/state"
import {timeAgo} from "@agenta/shared/utils"
import {ChatActionIconButton, ExecutionMetricsDisplay} from "@agenta/ui/components/presentational"
import {SkeletonBlock} from "@agenta/ui/ui"
import {ArrowClockwise, PencilSimple, TreeStructure} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {parseTraceTime} from "../model/traceTime"
import {messageCreatedAtAtomFamily} from "../state"

import {CopyAction} from "./CopyAction"
import {useTranscriptFeatures} from "./features"
import {TurnFeedback} from "./TurnFeedback"

/**
 * When the turn ran: the session turn's start, else when this tab first saw the message, else when
 * the message that opened it was sent (a run stopped before it started has no message of its own).
 */
const TurnTime = ({
    messageId,
    startedAt,
    sentAt,
}: {
    messageId: string
    startedAt?: string | null
    sentAt?: number
}) => {
    useAtomValue(nowTickAtom)
    const seenAt = useAtomValue(messageCreatedAtAtomFamily(messageId))
    const at = parseTraceTime(startedAt) ?? seenAt ?? sentAt
    if (at) return <span className="min-w-0 truncate">{timeAgo(at)}</span>
    return null
}

export interface MetaLineProps {
    messageId: string
    startedAt?: string | null
    /** When the message that opened the turn was sent (ms): the time of a turn with no message. */
    sentAt?: number
    /** The session's turns are still loading. */
    timePending: boolean
    figures?: TurnFigures
    copyText?: string
    /** Runs a failed or stopped turn again. */
    onRetry?: () => void
    /** Runs the chat again from this turn; on a user turn the message goes back to the composer. */
    onRewind?: () => void
    onViewTrace?: () => void
    feedback?: {sessionId: string; turnId: string} | null
    isUser?: boolean
    /** The last turn shows its line; an older one shows it on hover and focus. */
    always: boolean
}

/** A settled turn's line: when it ran, what it cost, and what the reader can do with it. */
export const MetaLine = ({
    messageId,
    startedAt,
    sentAt,
    timePending,
    figures,
    copyText,
    onRetry,
    onRewind,
    onViewTrace,
    feedback,
    isUser = false,
    always,
}: MetaLineProps) => {
    const t = useT(chatTurnFooterCatalog)
    const features = useTranscriptFeatures()
    const actions: ReactNode[] = []
    if (copyText) actions.push(<CopyAction key="copy" text={() => copyText} />)
    if (onRetry)
        actions.push(
            <ChatActionIconButton
                key="retry"
                label={t("chat.turnFooter.tryAgain")}
                icon={<ArrowClockwise size={14} />}
                onClick={onRetry}
            />,
        )
    if (onRewind)
        actions.push(
            <ChatActionIconButton
                key="rewind"
                label={t(isUser ? "chat.turnFooter.editAndRerun" : "chat.turnFooter.rerunTurn")}
                icon={isUser ? <PencilSimple size={14} /> : <ArrowClockwise size={14} />}
                onClick={onRewind}
            />,
        )
    if (onViewTrace)
        actions.push(
            <ChatActionIconButton
                key="trace"
                label={t("chat.turnFooter.viewTrace")}
                icon={<TreeStructure size={14} />}
                onClick={onViewTrace}
            />,
        )
    if (feedback && features.feedback)
        actions.push(
            <TurnFeedback key="feedback" sessionId={feedback.sessionId} turnId={feedback.turnId} />,
        )
    // Until the turn's facts are read, the line is one skeleton: the figures would push the buttons.
    if (timePending)
        return (
            <div data-always={always || undefined} className="ag-meta-line flex h-6 items-center">
                <SkeletonBlock active className="h-3 w-40 rounded-control-sm" />
            </div>
        )
    return (
        <div
            data-always={always || undefined}
            // Three figures and five buttons fit the 320px pane only closer together.
            className="ag-meta-line flex h-6 min-w-0 items-center gap-3 @max-[340px]:gap-1.5 text-meta text-muted-foreground"
        >
            <TurnTime messageId={messageId} startedAt={startedAt} sentAt={sentAt} />
            {/* A figure of 0 counts nothing: a run stopped before the model answered spent none. */}
            {figures?.totalTokens ? (
                <ExecutionMetricsDisplay metrics={figures} variant="plain" show={["tokens"]} />
            ) : null}
            {figures?.totalCost ? (
                <ExecutionMetricsDisplay metrics={figures} variant="plain" show={["cost"]} />
            ) : null}
            {actions.length ? (
                <span className="-ml-[5px] flex shrink-0 items-center gap-0.5 @max-[340px]:gap-0 @max-[340px]:-space-x-1">
                    {actions}
                </span>
            ) : null}
        </div>
    )
}
