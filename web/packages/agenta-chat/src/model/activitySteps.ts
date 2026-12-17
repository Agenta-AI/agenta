import {detectFileActivity, type FileActivity} from "@agenta/entities/session"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import type {ReasoningUIPart, TextUIPart, ToolUIPart} from "ai"

import {resolveToolDisplay} from "../skin/registry"

import {isExplainedByMcpNotice, mcpToolServerName, type McpServerNotice} from "./mcpServerNotice"
import {partToolName} from "./parts"
import type {RenderItem} from "./renderModel"
import {isNonFinalRunnerError, isSettled} from "./toolSummary"

// The activity fold's steps: reasoning is a thought, each call a tool step. The agent's messages
// to the reader are never steps: they show below the fold.
export type ActivityStep =
    | {
          kind: "thought"
          key: string
          text: string
          streaming: boolean
      }
    /** A browser-fulfilled tool (a connect, a question): the host renders its widget in place. */
    | {kind: "client"; key: string; part: ToolUIPart}
    | {
          kind: "tool"
          key: string
          part: ToolUIPart
          /** Files this step wrote — several consecutive writes fold into one step. */
          files: FileActivity[]
          /** How long the call took, when a trace recorded it. */
          durationMs?: number
      }

export interface TurnMessage {
    /** The position in `items`, so a caller can key it the way it keys the others. */
    index: number
    part: TextUIPart
    /** A thought had more work after it; it shows muted and leaves the chat once the run is over. */
    role: "thought" | "answer"
}

export interface ActivitySplit {
    steps: ActivityStep[]
    /** The agent's messages to the reader, in the order it wrote them. */
    messages: TurnMessage[]
}

/** A call that ran and failed. Hidden from the fold by product rule; it stays in the parts. */
export const hasFailed = (part: ToolUIPart): boolean =>
    (part.state as string) === "output-error" &&
    !isNonFinalRunnerError((part as {errorText?: string}).errorText)

export const SUGGEST_REPLIES_TOOL_NAME = "suggest_replies"

/** Not work worth a step; mirrors `HOUSEKEEPING_TOOLS` in the SDK's `tools/models.py`. */
const HOUSEKEEPING_TOOLS = new Set(["rename_session", "rename_agent", SUGGEST_REPLIES_TOOL_NAME])

const toolNameOf = (part: ToolUIPart): string =>
    canonicalClientToolName(partToolName(part)).toLowerCase()

export const isHousekeeping = (part: ToolUIPart): boolean =>
    HOUSEKEEPING_TOOLS.has(toolNameOf(part))

export const isSuggestReplies = (part: ToolUIPart): boolean =>
    toolNameOf(part) === SUGGEST_REPLIES_TOOL_NAME

/**
 * An MCP call whose failure nothing else on this turn accounts for.
 *
 * A failed call is normally kept out of the fold: the agent usually retries and recovers, and a red
 * row for a failure it handled is noise. An MCP call against a server that never joined is the one
 * failure it cannot recover from, and the notice card is what explains those — so when a notice for
 * that connection IS on the turn, the call stays hidden and the card speaks for it, and when none
 * is, hiding the call leaves the reader with nothing at all on the turn. That is the state a
 * disconnected connection produced: no notice, no row, no error text (round 6e).
 *
 * Scoped to MCP deliberately. Main's rule for every other failed call is untouched.
 */
const unexplainedMcpFailure = (part: ToolUIPart, notices: readonly McpServerNotice[]): boolean => {
    const wireName = partToolName(part)
    if (!mcpToolServerName(wireName)) return false
    return !isExplainedByMcpNotice(wireName, notices)
}

/**
 * A tool that words its own failure (the session tools: "Could not start a session") keeps its
 * failed row. The registry reads the canonical name, so the row stays whichever name the record
 * carries: an approved call is renamed from `mcp.agenta-tools.start_session` to `start_session`.
 */
const wordsItsFailure = (part: ToolUIPart): boolean =>
    !!resolveToolDisplay(partToolName(part), (part as {input?: unknown}).input).activity.failed

/** Whether a call is kept out of the fold. It stays in the parts and in the trace. */
export const hiddenFromFold = (
    part: ToolUIPart,
    notices: readonly McpServerNotice[] = [],
): boolean =>
    (hasFailed(part) && !unexplainedMcpFailure(part, notices) && !wordsItsFailure(part)) ||
    isHousekeeping(part)

/** A question that errored (bad schema, runner refusal, a stop): hidden like a failed call. */
const hiddenQuestion = (part: ToolUIPart): boolean =>
    (part.state as string) === "output-error" &&
    canonicalClientToolName(partToolName(part)) === "request_input"

const fileWritten = (part: ToolUIPart): FileActivity | null => {
    if ((part.state as string) !== "output-available") return null
    const activity = detectFileActivity(partToolName(part), (part as {input?: unknown}).input)
    return activity && activity.op !== "delete" ? activity : null
}

/** Last write per path wins, so a write then an edit reads as one file. */
const dedupeByPath = (files: FileActivity[]): FileActivity[] => {
    const byPath = new Map<string, FileActivity>()
    for (const file of files) byPath.set(file.path, file)
    return [...byPath.values()]
}

/** The notices this turn carries, whichever message of the run they arrived in. */
const noticesOf = (items: RenderItem[]): McpServerNotice[] =>
    items.flatMap((item) => (item.kind === "mcpNotice" ? [item.notice] : []))

const isFoldable = (item: RenderItem): boolean =>
    item.kind === "tools" ||
    item.kind === "clientTool" ||
    (item.kind === "part" && item.part.type === "reasoning")

const isMessage = (item: RenderItem): item is RenderItem & {kind: "part"; part: TextUIPart} =>
    item.kind === "part" && item.part.type === "text" && !!(item.part as TextUIPart).text?.trim()

export interface SplitTurnActivityOptions {
    /** The run is over: messages written between steps fold in as thoughts. */
    settled?: boolean
    /** The run stopped or failed: with no answer, its thoughts stay in the chat. */
    cutShort?: boolean
}

export const splitTurnActivity = (
    items: RenderItem[],
    {settled = false, cutShort = false}: SplitTurnActivityOptions = {},
): ActivitySplit => {
    // Read from the turn's own items: a notice can sit in a different message of the same run, so
    // the call it explains is not always beside it by the time the run is merged.
    const notices = noticesOf(items)
    const steps: ActivityStep[] = []
    // Each message with where it fell among the steps: `at` in the list, `work` steps seen so far.
    const written: {index: number; part: TextUIPart; at: number; work: number}[] = []
    let work = 0
    // Keyed by ordinal, not raw part position: the stream shuffles positions as it folds messages.
    let thoughts = 0
    // The call should come before the answer; for a model that answers first, thinking after
    // the call is not new work, so the answer before it stays the answer.
    let afterSuggestion = false
    items.forEach((item, position) => {
        if (isMessage(item)) {
            written.push({index: position, part: item.part, at: steps.length, work})
            return
        }
        if (!isFoldable(item)) return
        if (item.kind === "part") {
            const part = item.part as ReasoningUIPart
            const text = part.text ?? ""
            if (!text.trim()) return
            if (!afterSuggestion) work++
            steps.push({
                kind: "thought",
                key: `thought-${thoughts++}`,
                text,
                streaming: (part as {state?: string}).state === "streaming",
            })
            return
        }
        if (item.kind === "clientTool") {
            // A hidden call still ran, so a message before it was not the answer.
            afterSuggestion = false
            work++
            if (hiddenQuestion(item.part)) return
            steps.push({
                kind: "client",
                key: item.part.toolCallId ?? `client-${item.index}`,
                part: item.part,
            })
            return
        }
        if (item.kind !== "tools") return
        item.parts.forEach((part, n) => {
            if (isSuggestReplies(part)) afterSuggestion = true
            if (isHousekeeping(part)) return
            afterSuggestion = false
            work++
            if (hiddenFromFold(part, notices)) return
            const file = fileWritten(part)
            const last = steps[steps.length - 1]
            // A message folded in after the last step would otherwise land after a later write.
            const messageBetween = settled && written.at(-1)?.at === steps.length
            // A run of writes reads as one step: "Wrote a.md and 3 others".
            if (file && last?.kind === "tool" && last.files.length && !messageBetween) {
                last.files = dedupeByPath([...last.files, file])
                return
            }
            steps.push({
                kind: "tool",
                key: part.toolCallId ?? `tool-${item.index}-${n}`,
                part,
                files: file ? [file] : [],
            })
        })
    })
    // Once the run is over the reader keeps the messages after the last step, or the last one.
    const trailing = written.filter((message) => message.work === work)
    const keepsThoughts = settled && cutShort && !trailing.length
    const kept = new Set(
        !settled || keepsThoughts ? written : trailing.length ? trailing : written.slice(-1),
    )
    // Back to front, so each insert leaves the earlier `at` positions valid.
    for (let i = written.length - 1; i >= 0; i--) {
        const message = written[i]
        if (kept.has(message)) continue
        steps.splice(message.at, 0, {
            kind: "thought",
            key: `note-${i}`,
            text: message.part.text,
            streaming: false,
        })
    }
    const messages = written
        .filter((message) => kept.has(message))
        .map(
            ({index, part, work: at}): TurnMessage => ({
                index,
                part,
                role: at < work && (!settled || keepsThoughts) ? "thought" : "answer",
            }),
        )
    return {steps, messages}
}

/** Files the whole fold wrote, for the collapsed line's outcome. */
export const activityFiles = (steps: readonly ActivityStep[]): FileActivity[] =>
    dedupeByPath(steps.flatMap((step) => (step.kind === "tool" ? step.files : [])))

/** The step still in flight, if any; a client step is the reader's move and never counts. */
export const currentStep = (steps: readonly ActivityStep[]): ActivityStep | null => {
    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i]
        if (step.kind === "client") continue
        if (step.kind === "thought" ? step.streaming : !isSettled(step.part.state as string))
            return step
    }
    return null
}

/** Whether any step is still in flight. A gate awaiting the user counts: the run is not done.
 * An answered gate does not: the resumed run streams, and its result can land on a sibling call. */
export const hasLiveStep = (steps: readonly ActivityStep[]): boolean =>
    steps.some((step) =>
        step.kind === "client"
            ? false
            : step.kind === "thought"
              ? step.streaming
              : !isSettled(step.part.state as string) && step.part.state !== "approval-responded",
    )
