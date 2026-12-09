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
import {createT} from "@agenta/i18n"
import approvalCardCatalog from "@agenta/i18n/catalogs/chat.approvalCard"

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
    fieldLabel,
    fileTarget,
    oneLine,
    readableFieldRows,
} from "./approvalDescribers/approvalText"
import {summarizeApprovalInput} from "./approvalInputSummary"
import type {PendingApproval} from "./approvals"

export type {ApprovalPreview, ApprovalPreviewItem}

const tNow = createT(approvalCardCatalog)

const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === "object" && !Array.isArray(value))

/**
 * Field labels for platform tools whose argument names still say "drive": drives are volumes to
 * the user (#8953). Keyed by the canonical tool name, so a third-party tool with its own
 * `drive_id` (a Google Drive action) keeps its own label. Resolved per call, so the label follows
 * the current language.
 */
const PLATFORM_FIELD_LABELS: Readonly<Record<string, Readonly<Record<string, () => string>>>> = {
    read_drive: {drive_id: () => tNow("chat.approvalCard.itemVolume")},
    write_drive: {drive_id: () => tNow("chat.approvalCard.itemVolume")},
}

/** The label overrides for one tool, or none. Own keys only: a tool named `constructor` is not one. */
const platformFieldLabels = (toolName: string): Record<string, string> | undefined => {
    const name = canonicalToolName(toolName)
    if (!Object.prototype.hasOwnProperty.call(PLATFORM_FIELD_LABELS, name)) return undefined
    return Object.fromEntries(
        Object.entries(PLATFORM_FIELD_LABELS[name]!).map(([field, label]) => [field, label()]),
    )
}

/**
 * Rows for a tool with no describer: one per readable top-level argument, labelled by its field
 * name. Nested objects are skipped rather than stringified — a row of JSON is exactly what this
 * card exists to remove, and no row at all is more honest than one saying `{…}`.
 */
const genericItems = (
    input: unknown,
    homeSlug: string | null,
    toolName: string,
): ApprovalPreviewItem[] => {
    if (typeof input === "string" && input.trim()) return [{title: "Input", detail: oneLine(input)}]
    if (!isRecord(input)) return []
    const items = readableFieldRows(input, {
        resolvePaths: true,
        homeSlug,
        labels: platformFieldLabels(toolName),
    })
    if (items.length) return items
    // Nothing structured was readable — fall back to the payload's single primary field, if it
    // has one (a bash gate is its command, not a bag of arguments).
    const summary = summarizeApprovalInput(input)
    return summary.text && summary.label !== "Input"
        ? [{title: fieldLabel(summary.label), detail: oneLine(summary.text)}]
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
        items: genericItems(approval.input, homeSlug, approval.toolName),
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

/**
 * One row per pending gate, for a turn that parked several at once. This is what makes
 * "Approve all" an informed click now that the batch peek is gone: the same toggle that shows a
 * single gate's changes shows the whole batch's actions.
 */
export const describeBatchItems = (
    approvals: PendingApproval[],
    homeSlug: string | null = null,
    agentNames: Record<string, string | undefined> = {},
): ApprovalPreviewItem[] =>
    approvals.map((approval) => {
        const preview = describeApproval(approval, undefined, homeSlug)
        // A call that names an agent (`start_session`): its own sentence names its own agent.
        if (preview.agentRef) {
            const named = describeApproval(
                approval,
                undefined,
                homeSlug,
                agentNames[preview.agentRef],
            )
            return {title: named.sentence, detail: named.items[0]?.detail}
        }
        const display = resolveToolDisplay(approval.toolName, approval.input)
        return {
            title: display.activity.running || display.label,
            detail: preview.items[0]?.detail,
        }
    })

/** The agent refs of a batch's calls, for the card to look the agents up by name. */
export const batchAgentRefs = (
    approvals: PendingApproval[],
    homeSlug: string | null = null,
): string[] => [
    ...new Set(
        approvals.flatMap((approval) => {
            const ref = describeApproval(approval, undefined, homeSlug).agentRef
            return ref ? [ref] : []
        }),
    ),
]
