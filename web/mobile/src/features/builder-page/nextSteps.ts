import {createContext, useContext} from "react"

import {isToolPart, partToolName} from "@agenta/chat/model"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {tryParseJson} from "@agenta/shared/utils"
import type {ToolUIPart} from "ai"

import {agentPageHref} from "../agent-sidebar/agentPages"

import type {AgentRef} from "./paneAgent"

/** The step kinds the builder may suggest (`suggest_next_steps`); others are ignored. */
export const NEXT_STEP_KINDS = ["connect_channel", "share_access", "connect_app"] as const
export type NextStepKind = (typeof NEXT_STEP_KINDS)[number]

export interface NextStep {
    kind: NextStepKind
    /** The builder's one line: what the person gains. */
    detail: string
}

export interface NextSteps {
    agent: AgentRef
    steps: NextStep[]
    /** The `suggest_next_steps` call the block shows: a closed block stays closed per call. */
    callId: string
}

const isKind = (value: unknown): value is NextStepKind =>
    NEXT_STEP_KINDS.includes(value as NextStepKind)

/**
 * The agent and steps of the turn's last successful `suggest_next_steps` call, or null. The
 * result names the agent (`{agent: {id, name}, steps}`); a refused call has no agent, a denied one
 * no output. A step of an unknown kind is left out.
 */
export const readNextSteps = (parts: readonly unknown[] | undefined): NextSteps | null => {
    for (let at = (parts?.length ?? 0) - 1; at >= 0; at--) {
        const part = parts![at] as {type?: unknown}
        if (typeof part?.type !== "string" || !isToolPart(part.type)) continue
        const tool = part as ToolUIPart
        if (canonicalClientToolName(partToolName(tool)) !== "suggest_next_steps") continue
        if (tool.state !== "output-available") continue
        const output = typeof tool.output === "string" ? tryParseJson(tool.output) : tool.output
        const result = output as {agent?: {id?: unknown; name?: unknown}; steps?: unknown} | null
        const id = result?.agent?.id
        if (typeof id !== "string" || !id || !Array.isArray(result?.steps)) continue
        const name = typeof result.agent?.name === "string" ? result.agent.name : ""
        const steps = result.steps.flatMap((step): NextStep[] => {
            const {kind, detail} = (step ?? {}) as {kind?: unknown; detail?: unknown}
            return isKind(kind) && typeof detail === "string" ? [{kind, detail}] : []
        })
        return {agent: {id, name}, steps, callId: tool.toolCallId}
    }
    return null
}

const closedKey = (chatId: string, callId: string) =>
    `agenta:builder:next-steps-closed:${chatId}:${callId}`

/** True when the person closed the block of this call in this builder chat, in this browser. */
export const isNextStepsClosed = (chatId: string, callId: string): boolean => {
    try {
        return window.localStorage.getItem(closedKey(chatId, callId)) === "1"
    } catch {
        return false
    }
}

/** Keeps the block of this call closed after a reload. A browser that refuses storage forgets it. */
export const closeNextSteps = (chatId: string, callId: string) => {
    try {
        window.localStorage.setItem(closedKey(chatId, callId), "1")
    } catch {
        // Closed for this page only.
    }
}

/**
 * What the rows of a next steps block do on this surface. On the builder page "Test it" opens the
 * session in the pane and the steps open the agent's pane tabs; in the Builder panel every row
 * goes to the agent's own pages. Null outside a builder chat: no block shows.
 */
export interface NextStepsActions {
    testIt: (agent: AgentRef) => void
    openAgent: (agent: AgentRef) => void
    openAgentInNewTab: (agent: AgentRef) => void
    openStep: (agent: AgentRef, kind: NextStepKind) => void
}

export const NextStepsContext = createContext<NextStepsActions | null>(null)

export const useNextStepsActions = () => useContext(NextStepsContext)

/** The agent pane tab each step kind opens; `connect_app` opens Agent, where Integrations is. */
export const NEXT_STEP_PANE_TABS = {
    connect_channel: "channels",
    share_access: "access",
    connect_app: "agent",
} as const satisfies Record<NextStepKind, string>

/** The agent page a step opens from the Builder panel: the page of the step's pane tab. */
export const nextStepPageHref = (base: string, agentId: string, kind: NextStepKind) => {
    const tab = NEXT_STEP_PANE_TABS[kind]
    return tab === "channels"
        ? agentPageHref(base, agentId, "channels")
        : agentPageHref(base, agentId, "configuration", tab)
}

/** A request to show one pane tab of an agent tab, passed like the session request. */
export interface PaneTabRequest {
    agentId: string
    tab: (typeof NEXT_STEP_PANE_TABS)[NextStepKind]
}
