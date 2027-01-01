import type {SheetCell} from "../workbook"

export interface CsvRows {
    rows: string[][]
    /** Every row of the file, those past `maxRows` too. */
    total: number
}

/** RFC 4180 essentials: quotes, escaped quotes, and new lines in quotes. */
export function parseCsv(text: string, maxRows: number, delimiter = ","): CsvRows {
    const rows: string[][] = []
    let total = 0
    let row: string[] = []
    let cell = ""
    let inQuotes = false
    const endRow = () => {
        row.push(cell)
        cell = ""
        if (row.length > 1 || row[0] !== "") {
            total += 1
            if (rows.length < maxRows) rows.push(row)
        }
        row = []
    }
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (inQuotes) {
            if (ch !== '"') cell += ch
            else if (text[i + 1] === '"') {
                cell += '"'
                i++
            } else inQuotes = false
        } else if (ch === '"' && cell === "") inQuotes = true
        else if (ch === delimiter) {
            row.push(cell)
            cell = ""
        } else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && text[i + 1] === "\n") i++
            endRow()
        } else cell += ch
    }
    endRow()
    return {rows, total}
}

const NUMBER = /^[-+(]?\s*[$€£¥]?\s*[-+]?\d[\d,. ]*\s*[%€£¥]?\)?$/

/** Amounts and counts sit at the right of their column. */
export const csvCell = (value: string): SheetCell =>
    NUMBER.test(value.trim()) ? {value, numeric: true} : {value}
