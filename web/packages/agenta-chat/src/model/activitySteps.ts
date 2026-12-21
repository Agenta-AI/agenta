import {detectFileActivity, type FileActivity} from "@agenta/entities/session"
import type {ReasoningUIPart, TextUIPart, ToolUIPart} from "ai"

import {partToolName} from "./parts"
import type {RenderItem} from "./renderModel"
import {
    closesTurn,
    isHiddenCall,
    isHiddenRequest,
    isHousekeeping,
    mergeKey,
    type RuleContext,
} from "./timelineRules"
import {isSettled} from "./toolSummary"

// The activity fold's steps: reasoning is a thought, each call a tool step. The agent's messages
// to the reader are never steps: they show below the fold.
export type ActivityStep =
    | {
          kind: "thought"
          key: string
          /** Thoughts with no step between them are one step, in order. */
          texts: readonly [string, ...string[]]
          streaming: boolean
      }
    /** A browser-fulfilled tool (a connect, a question): the host renders its widget in place. */
    | {kind: "client"; key: string; part: ToolUIPart}
    | {
          kind: "tool"
          key: string
          part: ToolUIPart
          /** The calls right after it that read as this same step. */
          later: readonly ToolUIPart[]
          /** Files this step wrote. */
          files: readonly FileActivity[]
          /** How long the call took, when a trace recorded it. */
          durationMs?: number
      }

/** A step of the agent's own, not a request to the reader. */
export type AgentStep = Exclude<ActivityStep, {kind: "client"}>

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
    /** The agent did something, shown or not, so the turn has a time to tell. */
    worked: boolean
    /** The agent's own last call or thought, hidden ones too, so the run line can name it. */
    latest: {step: AgentStep; running: boolean} | null
    /** The id of the call a stop cut off, before it had its result; null when none was. */
    cut: string | null
}

const fileWritten = (part: ToolUIPart): FileActivity | null => {
    if ((part.state as string) !== "output-available") return null
    const activity = detectFileActivity(partToolName(part), (part as {input?: unknown}).input)
    return activity && activity.op !== "delete" ? activity : null
}

/** Last write per path wins, so a write then an edit reads as one file. */
const dedupeByPath = (files: readonly FileActivity[]): FileActivity[] => {
    const byPath = new Map<string, FileActivity>()
    for (const file of files) byPath.set(file.path, file)
    return [...byPath.values()]
}

/** What the rules need to know about the whole turn. A notice can sit in another message of the
 * same run, and an approval after the calls that wait for it. */
/** The calls of a turn that are the agent's own work, in order. */
const workCalls = (items: RenderItem[]): ToolUIPart[] =>
    items.flatMap((item) =>
        item.kind === "clientTool"
            ? [item.part]
            : item.kind === "tools"
              ? item.parts.filter((part) => !isHousekeeping(part))
              : [],
    )

/**
 * The call a stop cut off: the turn's last call, when it never had its result. A stop also ends
 * a call that waited for the reader, which the server then saves as denied or failed.
 */
const cutCall = (items: RenderItem[]): string | null => {
    const last = workCalls(items).at(-1)
    return last && last.state !== "output-available" ? (last.toolCallId ?? null) : null
}

const contextOf = (items: RenderItem[], stopped: boolean): RuleContext => ({
    notices: items.flatMap((item) => (item.kind === "mcpNotice" ? [item.notice] : [])),
    waiting: items.some((item) =>
        item.kind === "clientTool"
            ? !item.part.state.startsWith("output-")
            : item.kind === "tools" &&
              item.parts.some((part) => part.state === "approval-requested"),
    ),
    alone: workCalls(items).length === 1,
    cut: stopped ? cutCall(items) : null,
})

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
    /** The reader cut the run short, by Stop or a message: the call it cut off says where. */
    stopped?: boolean
    /** False leaves the agent's thoughts out of the steps. */
    thoughts?: boolean
    /** Debug mode: every call and every thought is a step of its own, in order. */
    every?: boolean
}

/** The step two neighbours make together; null when each keeps its own row. */
const merged = (last: ActivityStep, next: ActivityStep): ActivityStep | null => {
    if (last.kind === "thought" && next.kind === "thought")
        return {
            ...last,
            texts: [...last.texts, ...next.texts],
            streaming: next.streaming,
        }
    if (last.kind !== "tool" || next.kind !== "tool") return null
    const writes = last.files.length > 0 && next.files.length > 0
    const key = mergeKey(next.part)
    if (!writes && (key === null || key !== mergeKey(last.part))) return null
    return {
        ...last,
        later: [...last.later, next.part, ...next.later],
        files: writes ? dedupeByPath([...last.files, ...next.files]) : [],
    }
}

const mergeNeighbours = (steps: readonly ActivityStep[]): ActivityStep[] => {
    const rows: ActivityStep[] = []
    for (const step of steps) {
        const last = rows.at(-1)
        const both = last ? merged(last, step) : null
        if (both) rows[rows.length - 1] = both
        else rows.push(step)
    }
    return rows
}

const isRunning = (step: AgentStep): boolean =>
    step.kind === "thought" ? step.streaming : !isSettled(step.part.state)

/** Hides first, then merges: two thoughts with a hidden call between them are one step. */
export const splitTurnActivity = (
    items: RenderItem[],
    {
        settled = false,
        cutShort = false,
        stopped = false,
        thoughts = true,
        every = false,
    }: SplitTurnActivityOptions = {},
): ActivitySplit => {
    const context = contextOf(items, stopped && settled)
    const steps: ActivityStep[] = []
    const agentSteps: AgentStep[] = []
    // Each message with where it fell among the steps: `at` in the list, `work` steps seen so far.
    const written: {index: number; part: TextUIPart; at: number; work: number}[] = []
    let work = 0
    let worked = false
    // Keyed by ordinal, not raw part position: the stream shuffles positions as it folds messages.
    let thoughtCount = 0
    // The call should come before the answer; for a model that answers first, thinking after
    // the call is not new work, so the answer before it stays the answer.
    let afterOffer = false
    items.forEach((item, position) => {
        if (isMessage(item)) {
            written.push({index: position, part: item.part, at: steps.length, work})
            return
        }
        if (!isFoldable(item)) return
        if (item.kind === "part") {
            const part = item.part as ReasoningUIPart
            if (!part.text?.trim()) return
            worked = true
            if (!afterOffer) work++
            const step: AgentStep = {
                kind: "thought",
                key: `thought-${thoughtCount++}`,
                texts: [part.text],
                streaming: part.state === "streaming",
            }
            if (!thoughts) return
            agentSteps.push(step)
            steps.push(step)
            return
        }
        if (item.kind === "clientTool") {
            worked = true
            // A hidden call still ran, so a message before it was not the answer.
            afterOffer = false
            work++
            if (!every && isHiddenRequest(item.part, context)) return
            steps.push({
                kind: "client",
                key: item.part.toolCallId ?? `client-${item.index}`,
                part: item.part,
            })
            return
        }
        if (item.kind !== "tools") return
        item.parts.forEach((part, n) => {
            if (closesTurn(part)) afterOffer = true
            const housekeeping = isHousekeeping(part)
            if (housekeeping && !every) return
            worked = true
            // It is a step here, but still not work: the message before it can be the answer.
            if (!housekeeping) {
                afterOffer = false
                work++
            }
            const file = fileWritten(part)
            const step: AgentStep = {
                kind: "tool",
                key: part.toolCallId ?? `tool-${item.index}-${n}`,
                part,
                later: [],
                files: file ? [file] : [],
            }
            agentSteps.push(step)
            if (every || !isHiddenCall(part, context)) steps.push(step)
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
        if (kept.has(message) || !thoughts) continue
        steps.splice(message.at, 0, {
            kind: "thought",
            key: `note-${i}`,
            texts: [message.part.text],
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
        .filter(({role}) => thoughts || role === "answer")
    const running = agentSteps.findLast(isRunning)
    const last = running ?? agentSteps.at(-1)
    return {
        steps: every ? steps : mergeNeighbours(steps),
        messages,
        worked,
        latest: last ? {step: last, running: Boolean(running)} : null,
        cut: context.cut,
    }
}
