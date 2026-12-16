import {useMemo, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {getMessageChildUpdate, isPendingSendFailed} from "../assets"
import {CollapsibleMessageBody} from "../components/CollapsibleMessageBody"
import {useSessionTurnFooter} from "../hooks/useSessionTurnFooter"
import type {SlotSignal, TurnFailure, TurnViewModel} from "../model"
import {messageBodyKey} from "../state"

import {AttachmentChips, type MessageFile} from "./AttachmentChips"
import {ChildUpdateLine} from "./ChildUpdateLine"
import {useTranscriptFeatures} from "./features"
import {useChildSessions, useTranscriptHost} from "./host"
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
    const {UserText, Files = AttachmentChips} = useTranscriptHost().parts
    // Read in order: each quote, its note, then the message.
    const parts = useMemo(() => quotedMessageParts(text), [text])
    return (
        <TurnFrame from="user" last={last} arrives={arrives} live={last}>
            {files.length ? <Files files={files} align="end" /> : null}
            {parts.length ? (
                <div className="min-w-0 max-w-[88%] rounded-lg bg-secondary px-3 py-2 text-body text-foreground wrap-anywhere @lg:max-w-[80%]">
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
            <TurnSlot signal={signal} align="end" meta={meta} />
        </TurnFrame>
    )
}

/** A message that has no place in the transcript yet: held, on its way, or not sent. */
export interface OutgoingMessage {
    id: string
    text: string
    files: readonly MessageFile[]
    failure: TurnFailure | null
}

export const OutgoingTurn = ({message, arrives}: {message: OutgoingMessage; arrives: boolean}) => (
    <UserMessage
        id={message.id}
        text={message.text}
        files={message.files}
        signal={message.failure ? {kind: "error", failure: message.failure} : {kind: "empty"}}
        meta={{messageId: message.id, timePending: false, always: false, isUser: true}}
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
    const t = useT(chatTranscriptCatalog)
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
            <TurnFrame from="agent" last={last} arrives={arrives}>
                <ChildUpdateLine update={update} SessionLink={parts.SessionLink} />
            </TurnFrame>
        )
    }

    const signal: SlotSignal = isPendingSendFailed(turn.message)
        ? {
              kind: "error",
              failure: {what: "send", reason: t("chat.transcript.sendFailedReason")},
          }
        : META
    const accessory: ReactNode = messageAccessory?.(turn.message.id, sessionTurn.startedAt ?? null)
    return (
        <>
            {accessory}
            <UserMessage
                id={turn.message.id}
                text={text}
                files={files}
                signal={signal}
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
