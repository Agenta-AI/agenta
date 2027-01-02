import {useMemo, type ReactNode} from "react"

import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {useIsTouch} from "@agenta/ui/hooks"
import {useIsPhone} from "@agenta/ui/phone"
import {cn} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import {getMessageChildUpdate} from "../assets"
import {PHONE_MESSAGE} from "../assets/chatProse"
import {CollapsibleMessageBody} from "../components/CollapsibleMessageBody"
import {useSessionTurnFooter} from "../hooks/useSessionTurnFooter"
import type {SendFailure, SlotSignal, TurnViewModel} from "../model"
import {messageBodyKey} from "../state"

import {AttachmentChips, type MessageFile} from "./AttachmentChips"
import {ChildUpdateLine} from "./ChildUpdateLine"
import {useTranscriptFeatures} from "./features"
import {useChildSessions, useTranscriptHost} from "./host"
import {MessageActions} from "./MessageActions"
import {messageFiles} from "./messageFiles"
import type {MetaLineProps} from "./MetaLine"
import {quotedMessageParts} from "./quotedMessageParts"
import {TurnFrame} from "./TurnFrame"
import {TurnSlot} from "./TurnSlot"
import {UserQuoteBlock} from "./UserQuoteBlock"

const META: SlotSignal = {kind: "meta"}

/** A message of the person: its files, its bubble, and the slot under it. */
const UserMessage = ({
    id,
    text,
    files,
    signal,
    meta,
    last,
    arrives,
}: {
    id: string
    text: string
    files: readonly MessageFile[]
    signal: SlotSignal
    meta: MetaLineProps
    last: boolean
    arrives: boolean
}) => {
    const {parts: slots, compact} = useTranscriptHost()
    const {UserText, Files = AttachmentChips} = slots
    const phone = useIsPhone()
    const touch = useIsTouch()
    // Read in order: each quote, its note, then the message.
    const parts = useMemo(() => quotedMessageParts(text), [text])
    // A phone has no row of icons under a message: a hold on it opens them.
    const byHold = phone && touch
    const content = (
        <>
            {files.length ? <Files files={files} align="end" /> : null}
            {parts.length ? (
                <div
                    className={cn(
                        "min-w-0 max-w-[88%] bg-secondary px-3 outline outline-transparent -outline-offset-1 text-foreground wrap-anywhere @[608px]:max-w-[80%]",
                        PHONE_MESSAGE,
                        // 8px over and under, less what centres the words by eye.
                        compact
                            ? "rounded-xl pt-[7.15px] pb-[8.85px] text-body-sm"
                            : "rounded-lg pt-[7.45px] pb-[8.55px] text-body",
                    )}
                >
                    <CollapsibleMessageBody stateKey={messageBodyKey(id)}>
                        <div className="flex min-w-0 flex-col gap-2">
                            {parts.map((part, at) =>
                                part.kind === "quote" ? (
                                    <UserQuoteBlock key={at} quote={part.quote} />
                                ) : (
                                    <UserText key={at} text={part.text} />
                                ),
                            )}
                        </div>
                    </CollapsibleMessageBody>
                </div>
            ) : null}
        </>
    )
    return (
        <TurnFrame from="user" arrives={arrives} live={last}>
            {byHold && (meta.copyText || meta.onRewind) ? (
                <MessageActions meta={meta}>{content}</MessageActions>
            ) : (
                content
            )}
            {byHold && signal.kind !== "error" ? (
                // The gap to the answer, in place of the row.
                <div className="h-2" />
            ) : (
                <TurnSlot signal={signal} align="end" meta={meta} />
            )}
        </TurnFrame>
    )
}

/** A message that has no place in the transcript yet: held, on its way, or not sent. */
export interface OutgoingMessage {
    id: string
    text: string
    files: readonly MessageFile[]
    failure: SendFailure | null
}

export const OutgoingTurn = ({message, arrives}: {message: OutgoingMessage; arrives: boolean}) => (
    <UserMessage
        id={message.id}
        text={message.text}
        files={message.files}
        signal={message.failure ? {kind: "error", failure: message.failure} : {kind: "empty"}}
        meta={{
            messageId: message.id,
            timePending: false,
            always: false,
            isUser: true,
            copyText: message.text.trim(),
            // The red line on a phone has room for Retry only.
            onRewind: message.failure?.onEdit,
        }}
        last={false}
        arrives={arrives}
    />
)

export const UserTurn = ({
    turn,
    last,
    arrives,
}: {
    turn: TurnViewModel
    last: boolean
    arrives: boolean
}) => {
    const features = useTranscriptFeatures()
    const {sessionId, readsTurns, onRewind, messageAccessory, parts} = useTranscriptHost()
    const children = useChildSessions()
    const inspecting = useAtomValue(playgroundInspectorEnabledAtom)
    // A message has no trace of its own: it takes its time from the turn it started.
    const sessionTurn = useSessionTurnFooter({
        sessionId: readsTurns ? sessionId : "",
        traceId: turn.turnTraceId,
    })
    const files = useMemo(() => messageFiles(turn.items), [turn.items])
    const text = useMemo(
        () =>
            turn.items
                .flatMap((item) =>
                    item.kind === "part" && item.part.type === "text" ? [item.part.text] : [],
                )
                .join("\n\n"),
        [turn.items],
    )

    // Only the server's part makes a message a child's update; its text is for the model.
    const update = getMessageChildUpdate(turn.message)
    if (update) {
        if (!features.childSessions || children?.hasRow(update.sessionId)) return null
        return (
            <TurnFrame from="agent" arrives={arrives}>
                <ChildUpdateLine update={update} SessionLink={parts.SessionLink} />
            </TurnFrame>
        )
    }

    const accessory: ReactNode = messageAccessory?.(turn.message.id, sessionTurn.startedAt ?? null)
    return (
        <>
            {accessory}
            <UserMessage
                id={turn.message.id}
                text={text}
                files={files}
                signal={META}
                last={last}
                arrives={arrives}
                meta={{
                    messageId: turn.message.id,
                    startedAt: sessionTurn.startedAt,
                    timePending: sessionTurn.pending,
                    copyText: text.trim(),
                    onRewind: onRewind ? () => onRewind(turn) : undefined,
                    isUser: true,
                    always: inspecting,
                }}
            />
        </>
    )
}
