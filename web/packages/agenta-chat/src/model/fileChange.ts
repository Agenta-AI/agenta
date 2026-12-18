import {detectFileActivity, type FileActivityOp} from "@agenta/entities/session"
import type {ToolUIPart} from "ai"

import {partToolName} from "./parts"

export type FileDiffLine =
    | {kind: "add" | "remove" | "same"; text: string; number: number | null}
    /** Where two edits of one file do not touch. */
    | {kind: "gap"}

export type FileDiff =
    | {kind: "lines"; lines: FileDiffLine[]}
    | {kind: "too_large"}
    | {kind: "binary"}
    /** The call carries no text to read the change from. */
    | {kind: "unreadable"}
    /** Nothing to show: the file was deleted or only renamed. */
    | {kind: "none"}

export interface FileChange {
    path: string
    op: FileActivityOp | "rename"
    /** The old path of a renamed file. */
    from?: string
    added: number
    removed: number
    diff: FileDiff
}

/** Above this many lines a change shows no diff: the row opens the file. */
const MAX_DIFF_LINES = 2000
/** Above this many line pairs the two sides are listed whole instead of matched. */
const MAX_MATCH_CELLS = 250_000

const RENAME_TOOLS = new Set(["move_file", "rename_file"])

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const textAt = (input: Record<string, unknown>, keys: readonly string[]): string | undefined => {
    for (const key of keys) {
        const value = input[key]
        if (typeof value === "string") return value
    }
    return undefined
}

const OLD_KEYS = ["old_string", "oldText", "old_str", "search"] as const
const NEW_KEYS = ["new_string", "newText", "new_str", "replace"] as const
const CONTENT_KEYS = ["content", "contents", "file_text", "text"] as const

const toLines = (text: string): string[] => {
    if (!text) return []
    const lines = text.split("\n")
    if (lines.at(-1) === "") lines.pop()
    return lines
}

/** The longest common run of lines, as a plain line diff. */
const matchLines = (before: readonly string[], after: readonly string[]): FileDiffLine[] => {
    const out: FileDiffLine[] = []
    const push = (kind: "add" | "remove" | "same", text: string) =>
        out.push({kind, text, number: null})
    if (before.length * after.length > MAX_MATCH_CELLS) {
        before.forEach((text) => push("remove", text))
        after.forEach((text) => push("add", text))
        return out
    }
    const width = after.length + 1
    const longest = new Uint32Array((before.length + 1) * width)
    for (let i = before.length - 1; i >= 0; i--)
        for (let j = after.length - 1; j >= 0; j--)
            longest[i * width + j] =
                before[i] === after[j]
                    ? longest[(i + 1) * width + j + 1] + 1
                    : Math.max(longest[(i + 1) * width + j], longest[i * width + j + 1])
    let i = 0
    let j = 0
    while (i < before.length || j < after.length) {
        if (i < before.length && j < after.length && before[i] === after[j]) {
            push("same", before[i])
            i++
            j++
        } else if (
            j >= after.length ||
            (i < before.length && longest[(i + 1) * width + j] >= longest[i * width + j + 1])
        )
            push("remove", before[i++])
        else push("add", after[j++])
    }
    return out
}

const editsOf = (input: Record<string, unknown>): {before: string; after: string}[] => {
    const single = [input, ...(Array.isArray(input.edits) ? input.edits : [])]
    return single.flatMap((edit) => {
        if (!isRecord(edit)) return []
        const before = textAt(edit, OLD_KEYS)
        const after = textAt(edit, NEW_KEYS)
        return before === undefined && after === undefined
            ? []
            : [{before: before ?? "", after: after ?? ""}]
    })
}

const isBinary = (text: string): boolean => text.includes("\u0000")

const counted = (lines: FileDiffLine[]): Pick<FileChange, "added" | "removed" | "diff"> => ({
    added: lines.filter((line) => line.kind === "add").length,
    removed: lines.filter((line) => line.kind === "remove").length,
    diff: lines.length > MAX_DIFF_LINES ? {kind: "too_large"} : {kind: "lines", lines},
})

const NO_COUNTS = {added: 0, removed: 0}

const readChange = (
    op: FileActivityOp,
    input: unknown,
): Pick<FileChange, "added" | "removed" | "diff"> => {
    if (op === "delete") return {...NO_COUNTS, diff: {kind: "none"}}
    if (!isRecord(input)) return {...NO_COUNTS, diff: {kind: "unreadable"}}
    if (op === "write") {
        const content = textAt(input, CONTENT_KEYS)
        if (content === undefined) return {...NO_COUNTS, diff: {kind: "unreadable"}}
        if (isBinary(content)) return {...NO_COUNTS, diff: {kind: "binary"}}
        return counted(toLines(content).map((text, at) => ({kind: "add", text, number: at + 1})))
    }
    const edits = editsOf(input)
    if (!edits.length) return {...NO_COUNTS, diff: {kind: "unreadable"}}
    if (edits.some(({before, after}) => isBinary(before) || isBinary(after)))
        return {...NO_COUNTS, diff: {kind: "binary"}}
    return counted(
        edits.flatMap(({before, after}, at): FileDiffLine[] => [
            ...(at ? [{kind: "gap"} as const] : []),
            ...matchLines(toLines(before), toLines(after)),
        ]),
    )
}

const mergeDiffs = (first: FileChange, next: FileChange): FileChange => {
    if (next.op === "delete") return next
    if (next.op === "rename")
        return first.op === "write"
            ? {...first, path: next.path}
            : {...first, path: next.path, op: "rename", from: first.from ?? next.from}
    const diff: FileDiff =
        first.diff.kind === "lines" && next.diff.kind === "lines"
            ? next.op === "write"
                ? next.diff
                : {kind: "lines", lines: [...first.diff.lines, {kind: "gap"}, ...next.diff.lines]}
            : next.diff
    const replaced = next.op === "write"
    return {
        path: next.path,
        // A file created or renamed in this turn stays so, whatever was edited after.
        op: first.op === "write" || first.op === "rename" ? first.op : next.op,
        from: first.from,
        added: (replaced ? 0 : first.added) + next.added,
        removed: (replaced ? 0 : first.removed) + next.removed,
        diff,
    }
}

const renameOf = (name: string, input: unknown): FileChange | null => {
    const tail = name.split("__").at(-1)?.toLowerCase() ?? ""
    if (!RENAME_TOOLS.has(tail) || !isRecord(input)) return null
    const from = textAt(input, ["source", "old_path", "from"])
    const to = textAt(input, ["destination", "new_path", "to"])
    return from && to ? {path: to, from, op: "rename", ...NO_COUNTS, diff: {kind: "none"}} : null
}

const isSettledTool = (part: unknown): part is ToolUIPart =>
    isRecord(part) && part.state === "output-available" && typeof part.type === "string"

/** A finished call never changes, so its diff is read once per part. */
const SETTLED = new WeakMap<ToolUIPart, FileChange | null>()

/** What one finished call did to one file; null for any other call. */
export const fileChangeOf = (part: ToolUIPart): FileChange | null => {
    if (part.state !== "output-available") return readFileChange(part)
    const known = SETTLED.get(part)
    if (known !== undefined) return known
    const change = readFileChange(part)
    SETTLED.set(part, change)
    return change
}

const readFileChange = (part: ToolUIPart): FileChange | null => {
    const name = partToolName(part)
    const renamed = renameOf(name, part.input)
    if (renamed) return renamed
    const activity = detectFileActivity(name, part.input)
    return activity
        ? {path: activity.path, op: activity.op, ...readChange(activity.op, part.input)}
        : null
}

/** The files a turn's calls changed, one entry per file, in the order the run touched them. */
export const fileChanges = (parts: readonly unknown[]): FileChange[] => {
    const byPath = new Map<string, FileChange>()
    for (const part of parts) {
        if (!isSettledTool(part)) continue
        const change = fileChangeOf(part)
        if (!change) continue
        // A renamed file is the same file: it takes over what the run did under the old name.
        const was = change.from ?? change.path
        const seen = byPath.get(was)
        byPath.delete(was)
        byPath.set(change.path, seen ? mergeDiffs(seen, change) : change)
    }
    return [...byPath.values()]
}

/** A long run of unchanged lines folds; `head` and `tail` stay around each change. */
export type FoldedDiffLine = FileDiffLine | {kind: "fold"; key: number; lines: FileDiffLine[]}

const CONTEXT_LINES = 3
const MIN_FOLD = 4
/** A diff taller than this folds its middle too, so one card never takes the screen. */
export const DIFF_PREVIEW_LINES = 40

export const foldDiff = (lines: readonly FileDiffLine[]): FoldedDiffLine[] => {
    const out: FoldedDiffLine[] = []
    let at = 0
    while (at < lines.length) {
        if (lines[at].kind !== "same") {
            out.push(lines[at++])
            continue
        }
        let end = at
        while (end < lines.length && lines[end].kind === "same") end++
        const head = at === 0 ? 0 : CONTEXT_LINES
        const tail = end === lines.length ? 0 : CONTEXT_LINES
        const hidden = end - at - head - tail
        if (hidden < MIN_FOLD) out.push(...lines.slice(at, end))
        else {
            out.push(...lines.slice(at, at + head))
            out.push({kind: "fold", key: at, lines: lines.slice(at + head, end - tail)})
            out.push(...lines.slice(end - tail, end))
        }
        at = end
    }
    if (out.length <= DIFF_PREVIEW_LINES + MIN_FOLD) return out
    const rest = out
        .slice(DIFF_PREVIEW_LINES)
        .flatMap((line) => (line.kind === "fold" ? line.lines : [line]))
    return [...out.slice(0, DIFF_PREVIEW_LINES), {kind: "fold", key: -1, lines: rest}]
}
