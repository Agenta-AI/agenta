// Apart from `diffUtils` so that `@agenta/editor/diff` does not load js-yaml.
import yaml from "js-yaml"

import type {CodeLanguage} from "../plugins/code/types"

import {applyFolding, computeLineDiff, type DiffLine, type ExtendedDiffLine} from "./diffUtils"

/**
 * Compute diff between two objects and return GitHub-style diff format
 *
 * @param original - The original object to compare from
 * @param modified - The modified object to compare to
 * @param options - Configuration options for diff computation
 * @returns Unified diff string in the specified format
 */
export function computeDiff(
    original: unknown,
    modified: unknown,
    options: {
        language: CodeLanguage
        contextLines?: number
        enableFolding?: boolean
        foldThreshold?: number
        showFoldedLineCount?: boolean
    } = {language: "json"},
): string {
    const {
        language,
        contextLines = 3,
        enableFolding = false,
        foldThreshold = 10,
        showFoldedLineCount = true,
    } = options

    // Treat non-yaml languages as JSON for serialization
    const oldStr =
        language === "yaml" ? yaml.dump(original, {indent: 2}) : JSON.stringify(original, null, 2)
    const newStr =
        language === "yaml" ? yaml.dump(modified, {indent: 2}) : JSON.stringify(modified, null, 2)

    // Fast path: identical content — no diff needed
    if (oldStr === newStr) {
        return oldStr
            .split("\n")
            .map((line, i) => `${i + 1}|${i + 1}|context|${line}`)
            .join("\n")
    }

    const oldLines = oldStr.split("\n")
    const newLines = newStr.split("\n")

    // Compute line-by-line diff
    let diffLines: DiffLine[] | ExtendedDiffLine[] = computeLineDiff(
        oldLines,
        newLines,
        contextLines,
    )

    // Apply folding if enabled
    if (enableFolding) {
        diffLines = applyFolding(diffLines as DiffLine[], {
            contextLines,
            foldThreshold,
            showFoldedLineCount,
        })
    }

    // Convert to GitHub-style diff format with dual line numbers
    const result = diffLines
        .map((line) => {
            if (line.type === "fold") {
                const foldLine = line as ExtendedDiffLine
                const startLine = foldLine.startLine || ""
                const endLine = foldLine.endLine || ""
                return `${startLine}-${endLine}|${startLine}-${endLine}|fold|${line.content}|${foldLine.foldedLineCount || 0}`
            } else {
                const oldNum = line.oldLineNumber ? line.oldLineNumber.toString() : ""
                const newNum = line.newLineNumber ? line.newLineNumber.toString() : ""
                return `${oldNum}|${newNum}|${line.type}|${line.content}`
            }
        })
        .join("\n")

    return result
}
