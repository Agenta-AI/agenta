import {createContext, useContext, type ComponentType, type ReactNode} from "react"

import type {ToolUIPart} from "ai"
import type {Atom} from "jotai"

import type {ClientToolOutputHandler} from "../clientTools"
import type {McpServerNotice, TurnViewModel} from "../model"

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
    /** The row of a call the reader fulfils, `TurnClientTool`. Without it the step shows its words. */
    ClientTool?: ComponentType<{
        part: ToolUIPart
        /** The whole turn's parts. */
        parts: TurnViewModel["message"]["parts"]
        onOutput: ClientToolOutputHandler
    }>
    /** The servers that did not join the run, `McpNoticeCard`. */
    McpNotice?: ComponentType<{notices: readonly McpServerNotice[]}>
    /** Names another session and links it. */
    SessionLink?: ComponentType<{sessionId: string}>
    /** The Builder's next steps, over the suggested replies: `children` gets the titles it shows. */
    NextSteps?: ComponentType<{
        parts: readonly unknown[]
        children: (shown: readonly string[]) => ReactNode
    }>
}

/** What a turn reads from its trace. */
export interface TraceRead {
    isPending: boolean
    error?: string
}

export type ToolTimes = Readonly<Record<string, number>>

/** The traces of a chat's runs. */
export interface TranscriptTraces {
    /** Absent while the reader's role is unknown, and for a role that sees no traces. */
    open?: (traceId: string) => void
    /** A run that died with no answer keeps its failure here only. */
    read: (traceId: string) => Atom<TraceRead>
    /** How long each tool call of a finished run took, in ms, by its call id. */
    toolTimes: (traceId: string) => Atom<ToolTimes>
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
    /** Absent for a public visitor: then no trace is read. */
    traces?: TranscriptTraces
    /** The reader may connect the project's MCP servers. */
    fixesMcpServers?: boolean
    /** The agent's skill names: a sent `/name` of one of them draws as its chip. */
    skillNames?: ReadonlySet<string>
    /** Reads the session's messages again (a change that could not be read). */
    onReload?: () => void
    /** Sends a suggested reply as the person. */
    onReply?: (text: string) => void
    /** A chat in a side pane: 13px messages. */
    compact?: boolean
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
