import {createContext, useContext, type ComponentType, type ReactNode} from "react"

import type {ClientToolOutputHandler} from "../clientTools"
import type {TurnViewModel} from "../model"

import type {MessageFile} from "./AttachmentChips"
import type {ChildSessionsView} from "./childSessions"
import type {RunFailureInput} from "./failure"

/** What the app draws inside a turn, because it needs the app's own data or pages. */
export interface TranscriptParts {
    /** An agent's words, with the app's links. */
    Answer: ComponentType<{text: string; streaming: boolean}>
    UserText: ComponentType<{text: string}>
    /** Wraps `RunFailure` with the ways out this page can open. */
    RunFailure: ComponentType<{failure: Omit<RunFailureInput, "can" | "onSignIn">}>
    /** Wraps `AgentChanges` with the app's version history. */
    AgentChanges: ComponentType<{
        parts: readonly unknown[]
        finished: boolean
        latest: boolean
    }>
    /** Replaces the file chips (the public widget loads files with the visitor's key). */
    Files?: ComponentType<{files: readonly MessageFile[]; align: "start" | "end"}>
    /** Names another session and links it. */
    SessionLink?: ComponentType<{sessionId: string}>
    /** After everything the turn came to (the Builder's next steps). */
    AfterAnswer?: ComponentType<{parts: readonly unknown[]}>
}

/** What a conversation gives its turns. Keep it stable: every turn reads it. */
export interface TranscriptHost {
    sessionId: string
    /** The reader may ask the server for each turn's time and figures. Not a public visitor. */
    readsTurns: boolean
    parts: TranscriptParts
    /** Settles a connection, a secret or a question. Absent on a host that only reads. */
    onClientToolOutput?: ClientToolOutputHandler
    /** Runs the chat again from a turn. */
    onRewind?: (turn: TurnViewModel) => void
    /** Absent for a reader whose role sees no traces: then no trace is read either. */
    onViewTrace?: (traceId: string) => void
    /** Opens the place that fixes an MCP server. */
    onFixMcpServers?: () => void
    /** Reads the session's messages again (a change that could not be read). */
    onReload?: () => void
    /** Sends a suggested reply as the person. */
    onReply?: (text: string) => void
    /** What the host shows above a user message (the Builder's context line). */
    messageAccessory?: ((messageId: string, startedAt: string | null) => ReactNode) | null
}

export const TranscriptHostContext = createContext<TranscriptHost | null>(null)

export const useTranscriptHost = (): TranscriptHost => {
    const host = useContext(TranscriptHostContext)
    if (!host) throw new Error("A transcript turn needs a TranscriptHostContext")
    return host
}

/** The sessions this chat started. Its own context: it changes while they run. */
export const ChildSessionsContext = createContext<ChildSessionsView | null>(null)

export const useChildSessions = (): ChildSessionsView | null => useContext(ChildSessionsContext)
