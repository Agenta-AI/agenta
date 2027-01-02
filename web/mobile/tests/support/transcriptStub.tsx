import {createContext} from "react"

import type {OutgoingMessage, TranscriptHost} from "@agenta/chat/transcript"

export const ChildSessionsContext = createContext(null)

/** Stands in for `@agenta/chat/transcript`: what the host hands the transcript, as buttons to press. */
export const Transcript = ({
    host,
    outgoing = [],
}: {
    host: Partial<TranscriptHost>
    outgoing?: readonly OutgoingMessage[]
}) => {
    const {onRewind, onClientToolOutput, messageAccessory} = host
    return (
        <div data-testid="transcript" data-rewind={onRewind ? "true" : "false"}>
            {onRewind ? (
                <button data-testid="rewind" onClick={() => onRewind({message: {}} as never)} />
            ) : null}
            {onClientToolOutput ? (
                <button
                    data-testid="tool-answer"
                    onClick={() => void onClientToolOutput({} as never)}
                />
            ) : null}
            {outgoing.map(({id, text, failure}) =>
                failure ? (
                    <div key={id} data-testid="not-sent">
                        {text}
                        <button
                            data-testid="task-retry"
                            data-disabled={failure.onRetry ? "false" : "true"}
                            onClick={failure.onRetry}
                        >
                            {failure.reason.text}
                        </button>
                        {failure.onEdit ? (
                            <button data-testid="task-edit" onClick={failure.onEdit} />
                        ) : null}
                    </div>
                ) : null,
            )}
            <div data-testid="accessory">
                {messageAccessory ? messageAccessory("m1", null) : "none"}
            </div>
        </div>
    )
}
export const FloatingRunBar = () => null
export const useTranscriptAutoScroll = () => ({
    ref: {current: null},
    onScroll: () => undefined,
    edgeMask: "",
})
export const useTranscriptFeatures = () => ({quoteReply: true})
