import {$isAutoLinkNode, $isLinkNode} from "@lexical/link"
import {
    CHECK_LIST,
    ELEMENT_TRANSFORMERS,
    LINK,
    MULTILINE_ELEMENT_TRANSFORMERS,
    TEXT_FORMAT_TRANSFORMERS,
    Transformer,
    ElementTransformer,
    TextMatchTransformer,
} from "@lexical/markdown"
import {
    $convertFromMarkdownString as originalImport,
    $convertToMarkdownString as originalConvert,
} from "@lexical/markdown"
import {
    $createHorizontalRuleNode,
    $isHorizontalRuleNode,
    HorizontalRuleNode,
} from "@lexical/react/LexicalHorizontalRuleNode"
import {
    $createTableCellNode,
    $createTableNode,
    $createTableRowNode,
    $isTableCellNode,
    $isTableNode,
    $isTableRowNode,
    TableCellHeaderStates,
    TableCellNode,
    TableNode,
    TableRowNode,
} from "@lexical/table"
import {$getRoot, $isParagraphNode, $isTextNode, ElementNode, LexicalNode} from "lexical"

import {$restoreEscapes, protectEscapes, restoreEscapes} from "../utils/literalImport"

// Stores the original markdown divider patterns (e.g. ":---", "---:", ":---:")
// keyed by table node key so we can reproduce them exactly on export.
// Uses node key (string) instead of node identity because Lexical clones nodes on mutation.
const tableDividerMap = new Map<string, string[]>()

/** Imports markdown with every backslash kept as text, so exporting it gives the same text back. */
export function $convertFromMarkdownStringCustom(
    markdown: string,
    transformers: Transformer[],
    node?: ElementNode,
    shouldPreserveNewLines?: boolean,
): void {
    originalImport(protectEscapes(markdown), transformers, node, shouldPreserveNewLines)
    $restoreEscapes(node ?? $getRoot())
}

// Lexical's list export writes "- 1. a" as "- 1\. a". This prefix keeps its pattern from matching.
const LIST_TEXT_GUARD = "\uFDD2"

/** Exports markdown without adding escapes: the text a user typed is the text that is saved. */
export function $convertToMarkdownStringCustom(
    transformers: Transformer[],
    node?: ElementNode,
    shouldPreserveNewLines?: boolean,
): string {
    return originalConvert(transformers, node, shouldPreserveNewLines)
}

const LIST: ElementTransformer = {
    ...CHECK_LIST,
    export: (node, exportChildren) => {
        const output = CHECK_LIST.export(node, (item) => LIST_TEXT_GUARD + exportChildren(item))
        return output?.replaceAll(LIST_TEXT_GUARD, "") ?? null
    },
}

// Lexical escapes * _ ` ~ in the text it exports. Only the formatting tags around the text are
// needed from it, so it formats a stand-in that has nothing to escape.
const LITERAL_TEXT: TextMatchTransformer = {
    dependencies: [],
    export: (node, _exportChildren, exportFormat) => {
        if (!$isTextNode(node) || node.hasFormat("code")) return null
        const text = node.getTextContent()
        const core = text.trim()
        if (!core) return exportFormat(node, text)
        return exportFormat(node, text.replace(core, "x")).replace("x", () => core)
    },
    regExp: /(?!)/,
    type: "text-match",
}

const LITERAL_LINK: TextMatchTransformer = {
    ...LINK,
    export: (node, exportChildren) => {
        if (!$isLinkNode(node) || $isAutoLinkNode(node)) return null
        // A title keeps its own escapes, so only a bare quote needs one.
        const title = node
            .getTitle()
            ?.replace(/\\[^]|"/g, (match) => (match === '"' ? '\\"' : match))
        return `[${exportChildren(node)}](${node.getURL()}${title ? ` "${title}"` : ""})`
    },
    replace: (textNode, match) => {
        const linkText = LINK.replace?.(textNode, match)
        const link = linkText?.getParent()
        // Lexical unescapes both.
        if ($isLinkNode(link)) link.setURL(match[2]).setTitle(match[3] ?? null)
        return linkText
    },
}

export const HR: ElementTransformer = {
    dependencies: [HorizontalRuleNode],
    export: (node: LexicalNode) => {
        return $isHorizontalRuleNode(node) ? "***" : null
    },
    regExp: /^(---|\*\*\*|___)\s?$/,
    replace: (parentNode, _1, _2, isImport) => {
        const line = $createHorizontalRuleNode()

        // TODO: Get rid of isImport flag
        if (isImport || parentNode.getNextSibling() != null) {
            parentNode.replace(line)
        } else {
            parentNode.insertBefore(line)
        }

        // Only a typed rule moves the caret; an import must leave the selection alone.
        if (!isImport) line.selectNext()
    },
    type: "element",
}

// Very primitive table setup
const TABLE_ROW_REG_EXP = /^(?:\|)(.+)(?:\|)\s?$/
const TABLE_ROW_DIVIDER_REG_EXP = /^(?:\| ?:?-+:? ?)+\|\s?$/
export const TABLE: ElementTransformer = {
    dependencies: [TableNode, TableRowNode, TableCellNode],
    export: (node: LexicalNode) => {
        if (!$isTableNode(node)) {
            return null
        }

        const output: string[] = []

        for (const row of node.getChildren()) {
            const rowOutput = []
            if (!$isTableRowNode(row)) {
                continue
            }

            let isHeaderRow = false
            for (const cell of row.getChildren()) {
                // It's TableCellNode so it's just to make flow happy
                if ($isTableCellNode(cell)) {
                    rowOutput.push(
                        $convertToMarkdownStringCustom(PLAYGROUND_TRANSFORMERS, cell)
                            .replace(/\n/g, "\\n")
                            .trim(),
                    )
                    if (cell.__headerState === TableCellHeaderStates.ROW) {
                        isHeaderRow = true
                    }
                }
            }

            output.push(`| ${rowOutput.join(" | ")} |`)
            if (isHeaderRow) {
                const storedDividers = tableDividerMap.get(node.getKey())
                output.push(
                    `| ${rowOutput.map((_, i) => storedDividers?.[i] ?? "---").join(" | ")} |`,
                )
            }
        }

        return output.join("\n")
    },
    regExp: TABLE_ROW_REG_EXP,
    replace: (parentNode, _1, match, isImport) => {
        // Header row
        if (TABLE_ROW_DIVIDER_REG_EXP.test(match[0])) {
            const table = parentNode.getPreviousSibling()
            if (!table || !$isTableNode(table)) {
                return
            }

            // Preserve the original divider patterns (e.g. ":---", "---:", ":---:")
            const dividerCells = match[0]
                .trim()
                .replace(/^\||\|$/g, "")
                .split("|")
                .map((s) => s.trim())
            tableDividerMap.set(table.getKey(), dividerCells)

            const rows = table.getChildren()
            const lastRow = rows[rows.length - 1]
            if (!lastRow || !$isTableRowNode(lastRow)) {
                return
            }

            // Add header state to row cells
            lastRow.getChildren().forEach((cell) => {
                if (!$isTableCellNode(cell)) {
                    return
                }
                cell.setHeaderStyles(TableCellHeaderStates.ROW, TableCellHeaderStates.ROW)
            })

            // Remove line
            parentNode.remove()
            return
        }

        const matchCells = mapToTableCells(match[0])

        if (matchCells == null) {
            return
        }

        const rows = [matchCells]
        let sibling = parentNode.getPreviousSibling()
        let maxCells = matchCells.length

        while (sibling) {
            if (!$isParagraphNode(sibling)) {
                break
            }

            if (sibling.getChildrenSize() !== 1) {
                break
            }

            const firstChild = sibling.getFirstChild()

            if (!$isTextNode(firstChild)) {
                break
            }

            const cells = mapToTableCells(firstChild.getTextContent())

            if (cells == null) {
                break
            }

            maxCells = Math.max(maxCells, cells.length)
            rows.unshift(cells)
            const previousSibling = sibling.getPreviousSibling()
            sibling.remove()
            sibling = previousSibling
        }

        const table = $createTableNode()

        for (const cells of rows) {
            const tableRow = $createTableRowNode()
            table.append(tableRow)

            for (let i = 0; i < maxCells; i++) {
                tableRow.append(i < cells.length ? cells[i] : $createTableCell(""))
            }
        }

        const previousSibling = parentNode.getPreviousSibling()
        if ($isTableNode(previousSibling) && getTableColumnsSize(previousSibling) === maxCells) {
            previousSibling.append(...table.getChildren())
            parentNode.remove()
        } else {
            parentNode.replace(table)
        }

        if (!isImport) table.selectEnd()
    },
    type: "element",
}

function getTableColumnsSize(table: TableNode) {
    const row = table.getFirstChild()
    return $isTableRowNode(row) ? row.getChildrenSize() : 0
}

const $createTableCell = (textContent: string): TableCellNode => {
    // The row may come from an import, whose protection the cell's own import adds again.
    textContent = restoreEscapes(textContent).replace(/\\n/g, "\n")
    const cell = $createTableCellNode(TableCellHeaderStates.NO_STATUS)
    $convertFromMarkdownStringCustom(textContent, PLAYGROUND_TRANSFORMERS, cell)
    return cell
}

const mapToTableCells = (textContent: string): TableCellNode[] | null => {
    const match = textContent.match(TABLE_ROW_REG_EXP)
    if (!match || !match[1]) {
        return null
    }
    return match[1].split("|").map((text) => $createTableCell(text))
}

export const PLAYGROUND_TRANSFORMERS: Transformer[] = [
    HR,
    TABLE,
    LIST,
    ...ELEMENT_TRANSFORMERS,
    ...MULTILINE_ELEMENT_TRANSFORMERS,
    ...TEXT_FORMAT_TRANSFORMERS,
    LITERAL_LINK,
    LITERAL_TEXT,
]
