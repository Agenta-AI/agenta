/**
 * Change blocks: neighbouring changes of one call that share a title and a path, with the line
 * counts and labels a row shows. The approval dock draws them; the transcript's result rows read
 * their labels and summaries.
 */
import type {ReactNode} from "react"

import {computeTextDiffLines} from "@agenta/editor/diff"
import type {CatalogKey, TranslationValues} from "@agenta/i18n"
import type chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import type chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"

import type {
    ApprovalChange,
    ApprovalChangeDetail,
    ApprovalChangeRiskLine,
    ApprovalChangeSection,
} from "../skin/types"

/** One block of the card: the changes that share a title and a path. */
export interface ChangeBlock {
    title: string
    path: string[]
    section: ApprovalChangeSection
    changes: ApprovalChange[]
    risks: ApprovalChangeRiskLine[]
    fails: boolean
}

/** Groups neighbouring changes with the same title and path, so they share one header. */
export const groupChanges = (changes: ApprovalChange[]): ChangeBlock[] => {
    const blocks: ChangeBlock[] = []
    for (const change of changes) {
        const last = blocks[blocks.length - 1]
        const same =
            last &&
            last.title === change.title &&
            last.path.join("\u0000") === change.path.join("\u0000")
        const block = same
            ? last
            : {
                  title: change.title,
                  path: change.path,
                  section: change.section,
                  changes: [],
                  risks: [],
                  fails: false,
              }
        if (!same) blocks.push(block)
        block.changes.push(change)
        block.fails ||= Boolean(change.fails)
        for (const risk of change.risks) {
            if (!block.risks.some((known) => known.message === risk.message)) block.risks.push(risk)
        }
    }
    return mergeValueRows(blocks)
}

const onlyValues = (block: ChangeBlock) =>
    block.changes.every((change) => change.detail?.kind === "value_change")

/**
 * The model and its settings (the reasoning) read as one row: "claude-haiku-5-5 → default ·
 * Reasoning low". Consecutive model blocks of plain values join under the first one's name.
 */
const mergeValueRows = (blocks: ChangeBlock[]): ChangeBlock[] => {
    const merged: ChangeBlock[] = []
    for (const block of blocks) {
        const last = merged[merged.length - 1]
        if (
            last &&
            last.section === "model" &&
            block.section === "model" &&
            last.path[0] === block.path[0] &&
            onlyValues(last) &&
            onlyValues(block)
        ) {
            merged[merged.length - 1] = {
                ...last,
                path: last.path.slice(0, 1),
                changes: [...last.changes, ...block.changes],
                risks: [
                    ...last.risks,
                    ...block.risks.filter(
                        (risk) => !last.risks.some((known) => known.message === risk.message),
                    ),
                ],
                fails: last.fails || block.fails,
            }
            continue
        }
        merged.push(block)
    }
    return merged
}

export interface DiffRow {
    type: "context" | "added" | "removed" | "fold"
    content: string
    /** A fold row: how many unchanged lines it hides. */
    foldedLineCount?: number
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? /

/** The hunks of a unified diff: the file header lines before the first `@@` go, and each hunk
 * header becomes a fold of the unchanged lines it skips (none when it skips nothing). */
const unifiedRows = (diff: string): DiffRow[] => {
    const lines = diff.split("\n")
    const start = lines.findIndex((line) => line.startsWith("@@"))
    let nextOld = 1
    return (start === -1 ? lines : lines.slice(start)).flatMap((line): DiffRow[] => {
        const hunk = HUNK.exec(line)
        if (hunk) {
            const from = Number(hunk[1])
            const skipped = from - nextOld
            nextOld = from + Number(hunk[2] ?? 1)
            return skipped > 0 ? [{type: "fold", content: "", foldedLineCount: skipped}] : []
        }
        if (line.startsWith("@@")) return []
        if (line.startsWith("+")) return [{type: "added", content: line.slice(1)}]
        if (line.startsWith("-")) return [{type: "removed", content: line.slice(1)}]
        return [{type: "context", content: line.startsWith(" ") ? line.slice(1) : line}]
    })
}

const linesOf = (text: string | undefined, type: DiffRow["type"]): DiffRow[] =>
    text === undefined ? [] : text.split("\n").map((content) => ({type, content}))

/** The rows of a text detail: all of them, and the short form the card shows first. */
export const diffRows = (
    detail: Extract<ApprovalChangeDetail, {kind: "text_diff"}>,
): {full: DiffRow[]; short: DiffRow[]} => {
    if (detail.diff) {
        const rows = unifiedRows(detail.diff)
        return {full: rows, short: rows}
    }
    // No preview: the proposed fragments, removed text then added text, with no context.
    if (detail.fragmentsOnly) {
        const rows = [
            ...(detail.edits ?? []).flatMap((edit) => [
                ...linesOf(edit.old, "removed"),
                ...linesOf(edit.new, "added"),
            ]),
            ...linesOf(detail.new, "added"),
        ]
        return {full: rows, short: rows}
    }
    const full = computeTextDiffLines(detail.old ?? "", detail.new ?? "") as DiffRow[]
    // Long unchanged runs fold to one row, with two lines of context around each change.
    const short = computeTextDiffLines(detail.old ?? "", detail.new ?? "", {
        enableFolding: true,
        contextLines: 2,
        foldThreshold: 3,
    }) as DiffRow[]
    return {full, short}
}

/**
 * A block's label: its path, and the item it adds or removes. A grouped row shows it, and a phone
 * detail screen of the block takes it as its title.
 */
export const blockLabel = (block: ChangeBlock): string => {
    const item = block.changes.find((change) => change.detail?.kind === "item")?.detail
    const name = item?.kind === "item" ? item.name : undefined
    const path =
        name && block.path[block.path.length - 1] !== name ? [...block.path, name] : block.path
    return path.join(" › ") || block.title
}

/** Whether the card's main button removes: every change of it takes an item away. */
export const removesOnly = (changes: ApprovalChange[]): boolean =>
    changes.length > 0 &&
    changes.every((change) => change.detail?.kind === "item" && change.detail.change === "removed")

type Translate = (
    key: CatalogKey<typeof chatChangeCardStatesCatalog> | CatalogKey<typeof chatChangeCardCatalog>,
    values?: TranslationValues,
) => string

/** The short line a row shows beside its label: what the change does, in a few words. */
export const blockSummary = (block: ChangeBlock, t: Translate): string | undefined => {
    const detail = block.changes.find((change) => change.detail)?.detail
    if (!detail) return undefined
    switch (detail.kind) {
        case "text_diff": {
            const rows = diffRows(detail).full
            const added = rows.filter((row) => row.type === "added").length
            const removed = rows.filter((row) => row.type === "removed").length
            const addedText = t("chat.changeCardStates.linesAdded", {count: added})
            if (added && removed)
                return t("chat.changeCardStates.linesAddedRemoved", {
                    added: addedText,
                    removed,
                })
            if (added) return addedText
            if (removed) return t("chat.changeCardStates.linesRemoved", {count: removed})
            return undefined
        }
        case "value_change": {
            const value = (d: typeof detail) =>
                d.old !== undefined && d.new !== undefined
                    ? t("chat.changeCardStates.valueFromTo", {old: d.old, new: d.new})
                    : d.new
            // A merged row (the model and its reasoning): each later value names its field.
            const rest = block.changes
                .map((change) => change.detail)
                .filter((d): d is typeof detail => d?.kind === "value_change" && d !== detail)
                .map((d) => `${d.label} ${d.new ?? ""}`.trim())
            return [value(detail), ...rest].filter(Boolean).join(" · ")
        }
        case "item":
            if (detail.change === "removed") return t("chat.changeCard.itemRemoved")
            if (detail.files?.length)
                return t("chat.changeCardStates.filesCount", {count: detail.files.length})
            return detail.address ?? detail.description
        default:
            return undefined
    }
}

/** A row's label: the block's path, and the field a lone value change names (Model › Reasoning). */
export const rowLabel = (block: ChangeBlock): string => {
    const values = block.changes.filter((change) => change.detail?.kind === "value_change")
    const field =
        values.length === 1 && values[0].detail?.kind === "value_change"
            ? values[0].detail.label
            : undefined
    const last = block.path[block.path.length - 1]
    return field && field !== last ? [...block.path, field].join(" › ") : blockLabel(block)
}

/** The header every approval card and receipt shares: the Mark, the title and a meta line. */
export const ApprovalHeader = ({
    mark,
    title,
    meta,
}: {
    /** A 24 px Mark (`IconTile`, `AgentMark`). */
    mark: ReactNode
    title: string
    meta?: string
}) => (
    <div className="flex min-w-0 items-center gap-3 px-3 pb-2 pt-3">
        {mark}
        <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-label text-foreground" title={title}>
                {title}
            </span>
            {meta ? (
                <span className="truncate text-meta text-muted-foreground" title={meta}>
                    {meta}
                </span>
            ) : null}
        </div>
    </div>
)
