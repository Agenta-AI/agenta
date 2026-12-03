import {isToolPart, partToolName} from "@agenta/chat/model"
import type {MarkableSectionKey} from "@agenta/entity-ui/drill-in"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {tryParseJson} from "@agenta/shared/utils"
import type {ToolUIPart, UIMessage} from "ai"

import {sentContextOf} from "../builder/pageContext"

import {sectionsOfOperations} from "./changedSections"

/** An agent as the builder page names it. The name is empty when the source gives none. */
export interface AgentRef {
    id: string
    name: string
}

/** The builder tools whose result names the agent they created or saved. A `request_secret` for
 * another agent names it once the secret card saved the secret on it. */
const AGENT_RESULT_TOOLS = new Set(["create_agent", "edit_agent_config", "request_secret"])

/** The result fields read here (builder-backend spec, task 9.3). */
interface AgentToolResult {
    status?: unknown
    agent?: {id?: unknown; name?: unknown}
    revision?: {id?: unknown}
    /** The version the secret card saved (`request_secret`). */
    revision_id?: unknown
}

const parseResult = (output: unknown): AgentToolResult | null => {
    const value = typeof output === "string" ? tryParseJson(output) : output
    return value && typeof value === "object" ? (value as AgentToolResult) : null
}

/** The agent of one settled `create_agent`, `edit_agent_config` or `request_secret` call, or null. */
const agentOfToolPart = (part: UIMessage["parts"][number]): AgentRef | null => {
    if (!isToolPart(part.type)) return null
    const tool = part as ToolUIPart
    if (tool.state !== "output-available") return null
    if (!AGENT_RESULT_TOOLS.has(canonicalClientToolName(partToolName(tool)))) return null
    const result = parseResult(tool.output)
    const id = result?.agent?.id
    // A refusal carries no agent; a denied call has no output.
    if (typeof id !== "string" || !id) return null
    const name = typeof result?.agent?.name === "string" ? result.agent.name : ""
    return {id, name}
}

/** One settled agent tool call that names an agent. */
export interface AgentResult {
    toolCallId: string
    agent: AgentRef
    /** True when the call saved a new version or created the agent ("committed", "created"). */
    saved: boolean
    /** The revision the call saved, when its result names one. */
    revisionId: string | null
    /** The panel sections a saved edit changed; none for a new agent or an unsaved call. */
    changedSections: MarkableSectionKey[]
}

/** Every settled agent tool call that names an agent, in order. A secret saved on another agent
 * reads as a save of that agent's Secrets. */
export const agentResults = (messages: readonly UIMessage[]): AgentResult[] => {
    const results: AgentResult[] = []
    for (const message of messages) {
        if (message.role !== "assistant") continue
        for (const part of message.parts) {
            const agent = agentOfToolPart(part)
            if (!agent) continue
            const tool = part as ToolUIPart
            const result = parseResult(tool.output)
            const status = result?.status
            const input = tool.input as {operations?: unknown} | undefined
            const secret = status === "configured"
            const revisionId = secret ? result?.revision_id : result?.revision?.id
            results.push({
                toolCallId: tool.toolCallId,
                agent,
                saved: secret || status === "committed" || status === "created",
                revisionId: typeof revisionId === "string" && revisionId ? revisionId : null,
                changedSections: secret
                    ? ["secrets"]
                    : status === "committed"
                      ? sectionsOfOperations(input?.operations)
                      : [],
            })
        }
    }
    return results
}

/** The agent of the latest user message that carries a page context line, or null. */
export const latestContextAgent = (messages: readonly UIMessage[]): AgentRef | null => {
    for (let m = messages.length - 1; m >= 0; m--) {
        const message = messages[m]
        if (message.role !== "user") continue
        const agent = sentContextOf(message)?.agent
        if (agent?.id) return {id: agent.id, name: agent.name ?? ""}
    }
    return null
}
