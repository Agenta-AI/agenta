// Canonical since the desktop re-plumb: the OSS copy is deleted and both apps import this.
import type {UIMessage} from "ai"

/**
 * Tools with no external side effect — safe to rewind/retry past silently. v1 hardcodes
 * this; the principled source is a `readOnly` flag on the tool spec (see
 * `docs/design/agent-workflows/agent-chat-rewind.md`). A tool named for reading counts too
 * (`READ_ONLY_VERB`); everything else is treated as potentially side-effecting, so the user is
 * warned before rewinding past it.
 */
export const READ_ONLY_TOOLS = new Set(["search_docs"])

/** A tool named for reading ("list_agents", "mcp__agenta-tools__read_agent_config") changes nothing. */
const READ_ONLY_VERB = /^(list|read|get|search|find|query|view|describe)_/
/** A reading verb that also writes ("get_or_create_x", "find_and_replace") is not read-only. */
const WRITE_WORD =
    /(^|_)(and|or|create|update|delete|remove|replace|set|write|insert|upsert|send)(_|$)/

/** The tool's own name, without an MCP wrapper ("mcp__server__tool" or "mcp.server.tool"). */
const bareToolName = (name: string): string => name.split(/__|\./).filter(Boolean).pop() ?? name

const isReadOnly = (name: string): boolean => {
    if (READ_ONLY_TOOLS.has(name)) return true
    const bare = bareToolName(name)
    return READ_ONLY_VERB.test(bare) && !WRITE_WORD.test(bare)
}

/** Concatenated text of a message's text parts. */
export const messageText = (message: UIMessage): string =>
    message.parts
        .filter((p) => p.type === "text")
        .map((p) => (p as {text: string}).text)
        .join("")

/**
 * Names of side-effecting tools that ALREADY produced output within `messages` — i.e. real
 * actions a rewind cannot undo (e.g. a sent email). Read-only tools are ignored, and tool
 * calls that never ran (still awaiting approval, denied, errored) are ignored.
 */
export const sideEffectingToolsInRange = (messages: UIMessage[]): string[] => {
    const names = new Set<string>()
    for (const message of messages) {
        for (const part of message.parts) {
            if (!part.type.startsWith("tool-")) continue
            const ran = (part as {state?: string}).state === "output-available"
            const name = part.type.replace(/^tool-/, "")
            if (ran && !isReadOnly(name)) names.add(name)
        }
    }
    return [...names]
}
