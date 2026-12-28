/**
 * What an approval gate SAYS, in plain language.
 *
 * The card shows one sentence and a short list of readable rows — never the payload, a diff, or a
 * digest — and it shows the same thing to everyone, in every mode. That is only possible if the
 * per-tool knowledge is DATA rather than a React body, so this module resolves a gate to an
 * {@link ApprovalPreview}: registered describer first, generic fallback second.
 *
 * The generic fallback is not a placeholder. Most gates are ordinary tool calls, and
 * `resolveToolDisplay` already turns a raw tool name and its arguments into a sentence the
 * transcript rows use; reusing it here keeps the card and the row saying the same thing.
 */
import {PATH_KEYS} from "@agenta/entities/session"

import {
    canonicalToolName,
    inSentence,
    resolveApprovalDescriber,
    resolveToolDisplay,
} from "../skin/registry"
import type {ApprovalPreview, ApprovalPreviewItem} from "../skin/types"

import {BUILTIN_APPROVAL_DESCRIBERS} from "./approvalDescribers"
import {
    asSentence,
    fieldDetail,
    fieldLabel,
    fileTarget,
    oneLine,
    readableFieldRows,
} from "./approvalDescribers/approvalText"
import {summarizeApprovalInput} from "./approvalInputSummary"
import type {PendingApproval} from "./approvals"

export type {ApprovalPreview, ApprovalPreviewItem}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === "object" && !Array.isArray(value))

/**
 * Rows for a tool with no describer: one per readable top-level argument, labelled by its field
 * name. Nested objects are skipped rather than stringified — a row of JSON is exactly what this
 * card exists to remove, and no row at all is more honest than one saying `{…}`.
 */
const genericItems = (input: unknown, homeSlug: string | null): ApprovalPreviewItem[] => {
    if (typeof input === "string" && input.trim()) return [{title: "Input", detail: oneLine(input)}]
    if (!isRecord(input)) return []
    const items = readableFieldRows(input, {resolvePaths: true, homeSlug})
    if (items.length) return items
    // Nothing structured was readable — fall back to the payload's single primary field, if it
    // has one (a bash gate is its command, not a bag of arguments).
    const summary = summarizeApprovalInput(input)
    return summary.text && summary.label !== "Input"
        ? [{title: fieldLabel(summary.label), detail: fieldDetail(summary.label, summary.text)}]
        : []
}

/** The path argument a file tool names, if it has one. */
export const pathArgument = (input: unknown): string | undefined => {
    if (!isRecord(input)) return undefined
    for (const key of PATH_KEYS) {
        const value = input[key]
        if (typeof value === "string" && value.trim()) return value.trim()
    }
    return undefined
}

/** The articles a generic "<verb> a file" activity can carry. */
const GENERIC_FILE_ARTICLES = new Set(["a", "an", "the"])

/** "Reading a file" + `notes/a.md` → "reading notes/a.md" (#6349).
 * Singular only: a many-file tool's path is the SCOPE it searches, so naming it would misstate it. */
const namedFileActivity = (
    activity: string,
    input: unknown,
    homeSlug: string | null,
): string | undefined => {
    // Split on words rather than matching `/^(.*?)\s+(?:an?|the)\s+file$/`: a lazy prefix
    // followed by `\s+` can end anywhere inside a whitespace run, so an activity that is mostly
    // spaces backtracks quadratically (CodeQL js/polynomial-redos). Splitting is linear and the
    // parse is the same one, read from the end.
    const words = activity.trim().split(/\s+/)
    if (words.length < 3) return undefined
    const article = words[words.length - 2]!
    if (words[words.length - 1]!.toLowerCase() !== "file") return undefined
    if (!GENERIC_FILE_ARTICLES.has(article.toLowerCase())) return undefined
    const prefix = words.slice(0, -2).join(" ")
    if (!prefix) return undefined
    const path = pathArgument(input)
    return path ? `${prefix} ${fileTarget(path, homeSlug)}` : undefined
}

/**
 * The preview for any tool without a describer: the humanized activity as the sentence, and the
 * payload's readable arguments as rows.
 */
const genericPreview = (approval: PendingApproval, homeSlug: string | null): ApprovalPreview => {
    const display = resolveToolDisplay(approval.toolName, approval.input)
    const source = display.source ? ` from ${display.source}` : ""
    const running =
        display.kind === "file"
            ? (namedFileActivity(display.activity.running, approval.input, homeSlug) ??
              display.activity.running)
            : display.activity.running
    return {
        sentence: asSentence(
            `The agent wants your approval before ${inSentence(running)}${source}`,
        ),
        items: genericItems(approval.input, homeSlug),
    }
}

/** The plain-English copy for one gate. Never throws: a describer that fails falls back.
 * `appName` answers late, so the card resolves twice — same shape as `resolveToolDisplay`.
 * `homeSlug` names the home drive, whose files show under `agent-files/`. `agentName` is the
 * name of the agent that the preview's `agentRef` names, once the card has looked it up;
 * `driveNames` names the drives of its `driveRefs` the same way. */
export const describeApproval = (
    approval: PendingApproval,
    appName?: string,
    homeSlug: string | null = null,
    agentName?: string,
    driveNames?: Readonly<Record<string, string>>,
): ApprovalPreview => {
    // Canonical for the lookup: the same platform tool must resolve under every harness, so a
    // `mcp__agenta-tools__commit_revision` gate gets the commit describer too.
    const name = canonicalToolName(approval.toolName)
    const describer = resolveApprovalDescriber(name) ?? BUILTIN_APPROVAL_DESCRIBERS[name]
    if (describer) {
        try {
            const preview = describer(
                approval.input,
                approval.manifest,
                appName,
                approval.changePreview,
                agentName,
                driveNames,
            )
            if (preview) return preview
        } catch {
            // A describer that cannot read its own payload must not take the card down with it.
        }
    }
    return genericPreview(approval, homeSlug)
}

/** Tools whose raw input is ids and slugs, and whose card already names each field for a reader.
 * The other cards describe a change, not the input, so their steps keep the input as it is. */
const NAMED_INPUTS = new Set(["start_session"])

/** A call's input as its card names it ("First message: …"), so an opened step reads like the card
 * that asked for it. Null for a tool not named that way, or one with nothing to name. */
export const describedInput = (toolName: string, input: unknown): ApprovalPreviewItem[] | null => {
    const name = canonicalToolName(toolName)
    const describer = NAMED_INPUTS.has(name) ? BUILTIN_APPROVAL_DESCRIBERS[name] : undefined
    if (!describer) return null
    try {
        const items = describer(input, undefined)?.items
        return items?.length ? items : null
    } catch {
        return null
    }
}

/** A change's agent: the one it creates, else its base revision's agent, else the preview's. */
export const changeAgentName = (
    preview: ApprovalPreview,
    versions: {agentName?: string},
): string | undefined => preview.header?.path[0] ?? versions.agentName ?? preview.agentName
