import {useEffect, useRef, useState, type ReactNode} from "react"

import type {TurnFigures} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {nowTickAtom} from "@agenta/shared/state"
import {timeAgo} from "@agenta/shared/utils"
import {ChatActionIconButton, ExecutionMetricsDisplay} from "@agenta/ui/components/presentational"
import {cn, SkeletonBlock} from "@agenta/ui/ui"
import {ArrowClockwise, Check, Copy, PencilSimple, TreeStructure} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {parseTraceTime} from "../model/traceTime"
import {messageCreatedAtAtomFamily} from "../state"

import {useTranscriptFeatures} from "./features"
import {TurnFeedback} from "./TurnFeedback"

const COPIED_MS = 1500

const CopyAction = ({text}: {text: string}) => {
    const t = useT(chatTurnFooterCatalog)
    const [copied, setCopied] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    useEffect(() => () => clearTimeout(timer.current), [])
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text)
        } catch {
            // The browser refused the clipboard: the icon stays, so nothing claims it was copied.
            return
        }
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPIED_MS)
    }
    return (
        <ChatActionIconButton
            label={copied ? t("chat.turnFooter.copied") : t("chat.turnFooter.copy")}
            icon={
                <span key={String(copied)} className={cn("flex", copied && "ag-pop")}>
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                </span>
            }
            onClick={() => void copy()}
            // The check is the feedback; a tooltip only repeats it.
            tooltip={!copied}
        />
    )
}

/** When the turn ran: the session turn's start, else when this tab first saw the message. */
const TurnTime = ({messageId, startedAt}: {messageId: string; startedAt?: string | null}) => {
    useAtomValue(nowTickAtom)
    const seenAt = useAtomValue(messageCreatedAtAtomFamily(messageId))
    const at = parseTraceTime(startedAt) ?? seenAt
    if (at) return <span className="whitespace-nowrap">{timeAgo(at)}</span>
    return null
}

export interface MetaLineProps {
    messageId: string
    startedAt?: string | null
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
    if (copyText) actions.push(<CopyAction key="copy" text={copyText} />)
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
    // The two thumbs are one action here and two buttons on the line.
    const buttons = actions.length + (feedback && features.feedback ? 1 : 0)
    const crowded = buttons > 3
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
            className="ag-meta-line flex h-6 min-w-0 items-center gap-3 text-meta text-muted-foreground"
        >
            <TurnTime messageId={messageId} startedAt={startedAt} />
            {figures?.totalTokens !== undefined ? (
                <ExecutionMetricsDisplay metrics={figures} variant="plain" show={["tokens"]} />
            ) : null}
            {figures?.totalCost !== undefined ? (
                // Five buttons and three figures are wider than the 320px pane: the cost goes.
                <span className={cn("flex", crowded && "@max-[340px]:hidden")}>
                    <ExecutionMetricsDisplay metrics={figures} variant="plain" show={["cost"]} />
                </span>
            ) : null}
            {actions.length ? (
                <span className="-ml-[5px] flex shrink-0 items-center gap-0.5">{actions}</span>
            ) : null}
        </div>
    )
}
