import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {isShippedSkillPath, SHIPPED_SKILL_NAMES} from "@agenta/shared/shippedSkills"
import {SHIPPED_TOOL_NAMES} from "@agenta/shared/shippedTools"
import type {ToolUIPart} from "ai"

import {isEmptyCommand, onlyReads} from "../assets/shellCommand"
import {resolveToolDisplay, searchedApp} from "../skin/registry"

import {isExplainedByMcpNotice, mcpToolServerName, type McpServerNotice} from "./mcpServerNotice"
import {partToolName} from "./parts"
import {isDeferredError, isNonFinalRunnerError} from "./toolSummary"

/** What the timeline leaves out, and which calls in a row are one step. A hidden call stays in the
 * trace, and the run line can still name it while it runs. */

const toolNameOf = (part: ToolUIPart): string =>
    canonicalClientToolName(partToolName(part)).toLowerCase()

const inputOf = (part: ToolUIPart): Record<string, unknown> =>
    typeof part.input === "object" && part.input !== null
        ? (part.input as Record<string, unknown>)
        : {}

const textAt = (part: ToolUIPart, key: string): string => {
    const value = inputOf(part)[key]
    return typeof value === "string" ? value : ""
}

const outputOf = (part: ToolUIPart): unknown =>
    part.state === "output-available" ? part.output : undefined

const errorTextOf = (part: ToolUIPart): string | undefined =>
    part.state === "output-error" ? part.errorText : undefined

/** A call that ran and failed. */
export const hasFailed = (part: ToolUIPart): boolean =>
    part.state === "output-error" && !isNonFinalRunnerError(part.errorText)

/** A call that gave way to another approval. The agent asks for it again. */
export const hasWaited = (part: ToolUIPart): boolean => isDeferredError(errorTextOf(part))

export const SUGGEST_REPLIES_TOOL_NAME = "suggest_replies"

/** Not work: a run of only these has no run line, and a message before one can be the answer. */
const HOUSEKEEPING_TOOLS = new Set([
    "rename_session",
    "rename_agent",
    "suggest_next_steps",
    SUGGEST_REPLIES_TOOL_NAME,
])

export const isHousekeeping = (part: ToolUIPart): boolean =>
    HOUSEKEEPING_TOOLS.has(toolNameOf(part))

export const isSuggestReplies = (part: ToolUIPart): boolean =>
    toolNameOf(part) === SUGGEST_REPLIES_TOOL_NAME

/** The offers that follow the answer: thinking after one is not new work. */
export const closesTurn = (part: ToolUIPart): boolean =>
    isSuggestReplies(part) || toolNameOf(part) === "suggest_next_steps"

export interface RuleContext {
    /** The servers that did not join; their card speaks for a call that failed on them. */
    notices: readonly McpServerNotice[]
    /** Something in the turn still waits for the reader. */
    waiting: boolean
    /** The turn made one call, so it has no other step to stand for its work. */
    alone: boolean
    /** The call a stop cut off: it keeps its row, to say where the run stopped. */
    cut: string | null
}

/**
 * A failed call on a server outside Agenta that nothing else on the turn accounts for. The agent
 * cannot recover from a server that never joined, so with no notice the row is all the reader gets.
 */
const isUnexplainedMcpFailure = (
    part: ToolUIPart,
    notices: readonly McpServerNotice[],
): boolean => {
    const name = partToolName(part)
    if (canonicalClientToolName(name) !== name || !mcpToolServerName(name)) return false
    return !isExplainedByMcpNotice(name, notices)
}

/** The session tools say their own failure ("Could not start Release writer"). */
const wordsItsFailure = (part: ToolUIPart): boolean =>
    Boolean(resolveToolDisplay(partToolName(part), part.input).activity.failed)

const isAsked = (part: ToolUIPart): boolean =>
    Boolean(part.approval) || part.state === "approval-requested"

/** What the agent reads about itself. */
const SETUP_READS = new Set(["read_config", "read_agent_config", "get_current_session"])
const TOOL_SEARCHES = new Set(["search_tools", "discover_tools"])
const FILE_READS = new Set(["read", "grep", "glob", "ls", "find"])

/** One entry per rule of the design; take one out to show those rows again. */
const HIDES: Record<string, (part: ToolUIPart, context: RuleContext) => boolean> = {
    // A failed call is tried again; the only call of a turn is not, so it keeps its row.
    failed: (part, {notices, alone}) =>
        !alone &&
        hasFailed(part) &&
        !isUnexplainedMcpFailure(part, notices) &&
        !wordsItsFailure(part),
    waited: (part, {waiting}) => hasWaited(part) && !waiting,
    emptySearch: (part) =>
        TOOL_SEARCHES.has(toolNameOf(part)) && !searchedApp(part.input, outputOf(part)),
    shippedSkill: (part) =>
        toolNameOf(part) === "skill" && SHIPPED_SKILL_NAMES.has(textAt(part, "skill")),
    shippedFile: (part) =>
        FILE_READS.has(toolNameOf(part)) &&
        ["file_path", "path"].some((key) => isShippedSkillPath(textAt(part, key))),
    shippedFileByCommand: (part) =>
        textAt(part, "command") !== "" && onlyReads(textAt(part, "command"), isShippedSkillPath),
    setupRead: (part) => SETUP_READS.has(toolNameOf(part)),
    emptyCommand: (part) =>
        typeof inputOf(part).command === "string" && isEmptyCommand(textAt(part, "command")),
}

/** A call the reader was asked about always keeps its row, unless it failed or had to wait. */
const ALSO_WHEN_ASKED = new Set(["failed", "waited"])

/** Whether a call gets no row. */
export const isHiddenCall = (part: ToolUIPart, context: RuleContext): boolean =>
    isHousekeeping(part) ||
    (part.toolCallId !== context.cut &&
        Object.entries(HIDES).some(
            ([rule, hides]) =>
                (ALSO_WHEN_ASKED.has(rule) || !isAsked(part)) && hides(part, context),
        ))

/** A request to the reader that gave way to another one, or a question that could not be asked. */
export const isHiddenRequest = (part: ToolUIPart, context: RuleContext): boolean =>
    part.toolCallId !== context.cut &&
    (HIDES.waited(part, context) ||
        (part.state === "output-error" && toolNameOf(part) === "request_input"))

const MERGED_STATES: ReadonlySet<string> = new Set([
    "input-streaming",
    "input-available",
    "output-available",
])

/** Calls with the same key in a row are one step: checks, commands, web searches, web pages, and
 * the same tool of the same app. Null for a call that always keeps its own row. */
export const mergeKey = (part: ToolUIPart): string | null => {
    if (isAsked(part) || !MERGED_STATES.has(part.state)) return null
    const wireName = partToolName(part)
    const name = toolNameOf(part)
    const {kind, icon, check} = resolveToolDisplay(wireName, part.input)
    if (check) return "check"
    // Of Agenta's own tools, only the one that runs an app's tool repeats the same work.
    const isOurs = SHIPPED_TOOL_NAMES.has(name) || canonicalClientToolName(wireName) !== wireName
    if (isOurs && name !== "run_tool") return null
    if (icon === "web-search" || icon === "web-fetch") return icon
    switch (kind) {
        case "shell":
            return "command"
        case "gateway":
            if (name !== "run_tool") return name
            // Its arguments can still be on their way, so nobody knows yet which tool it runs.
            return textAt(part, "tool")
                ? `${textAt(part, "integration")}/${textAt(part, "tool")}`.toLowerCase()
                : null
        case "mcp":
            return name
        case "platform":
        case "file":
            return null
        default: {
            const unreachable: never = kind
            return unreachable
        }
    }
}
