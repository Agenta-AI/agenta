// Workbook bytes → cell strings (design D5); only text leaves here, never SheetJS HTML.
import {read, SSF, utils, type CellObject, type WorkSheet} from "xlsx"

import type {CellOrigin} from "./cellAddress"

/**
 * A stored value with its formula if any, or the formula of a cell that has no stored value.
 * `raw` is the stored number when the display text differs from it (`25.6%` stores `0.256`).
 */
export type SheetCell =
    | {value: string; formula?: string; numeric?: true; raw?: string}
    | {formula: string}

/** The size of the sheet in the file; `rows` can hold less of it (the caps). */
export interface SheetSize {
    rows: number
    columns: number
}

export interface Sheet {
    name: string
    rows: SheetCell[][]
    size: SheetSize
    /** Where `rows[0][0]` sits in the sheet; the used range need not start at A1. */
    origin: CellOrigin
}

export interface Workbook {
    sheets: Sheet[]
}

export const ROW_CAP = 500
export const COL_CAP = 50

const EMPTY: SheetCell = {value: ""}

/** The closed mapping table of D5. */
export function toSheetCell(cell: CellObject | undefined): SheetCell {
    if (!cell) return EMPTY
    const formula = cell.f ? `=${cell.f}` : undefined
    if (cell.t === "z") return formula ? {formula} : EMPTY
    const value = cell.w ?? String(cell.v ?? "")
    // A date is a serial number underneath; its display text is the useful form.
    const date = cell.t === "d" || (typeof cell.z === "string" && SSF.is_date(cell.z))
    const raw = cell.t === "n" && !date ? String(cell.v) : value
    return {
        value,
        ...(formula ? {formula} : {}),
        ...(cell.t === "n" || cell.t === "d" ? {numeric: true as const} : {}),
        ...(raw !== value ? {raw} : {}),
    }
}

const isEmpty = (cell: SheetCell): boolean => "value" in cell && cell.value === ""

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0]

const startsWith = (bytes: Uint8Array, magic: number[]): boolean =>
    magic.every((byte, i) => bytes[i] === byte)

const EMPTY_SHEET = {rows: [], size: {rows: 0, columns: 0}, origin: {r: 0, c: 0}}

/** SheetJS reads `sheetRows` rows, and keeps the whole range of a longer sheet beside them. */
const lastRowOf = (sheet: WorkSheet): number => {
    const full: unknown = sheet["!fullref"]
    return typeof full === "string" ? utils.decode_range(full).e.r : 0
}

function readSheet(name: string, sheet: WorkSheet): Sheet {
    const ref = sheet["!ref"]
    if (!ref) return {name, ...EMPTY_SHEET}
    const start = utils.decode_range(ref).s
    const origin = {r: start.r, c: start.c}
    let lastRow = -1
    let lastCol = -1
    for (const address of Object.keys(sheet)) {
        if (address.startsWith("!")) continue
        if (isEmpty(toSheetCell(sheet[address] as CellObject))) continue
        const {r, c} = utils.decode_cell(address)
        if (r > lastRow) lastRow = r
        if (c > lastCol) lastCol = c
    }
    if (lastRow < start.r || lastCol < start.c) return {name, ...EMPTY_SHEET}

    const rowCount = lastRow - start.r + 1
    const colCount = lastCol - start.c + 1
    const rows: SheetCell[][] = []
    for (let r = start.r; r < start.r + Math.min(rowCount, ROW_CAP); r++) {
        const row: SheetCell[] = []
        for (let c = start.c; c < start.c + Math.min(colCount, COL_CAP); c++)
            row.push(toSheetCell(sheet[utils.encode_cell({r, c})] as CellObject | undefined))
        rows.push(row)
    }
    return {
        name,
        rows,
        size: {
            rows:
                rowCount > ROW_CAP ? Math.max(rowCount, lastRowOf(sheet) - start.r + 1) : rowCount,
            columns: colCount,
        },
        origin,
    }
}

// A workbook may unpack to at most this much XML, and to at most this many times its own size.
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024
const MAX_UNPACK_RATIO = 100

/** Thrown before parsing when the ZIP would unpack past the limits (a zip bomb or a huge sheet). */
export class UnpackTooLarge extends Error {
    constructor(readonly unpackedBytes: number) {
        super("workbook unpacks too large")
    }
}

/** The entries' declared uncompressed sizes, read from the ZIP central directory; null if unreadable. */
export function zipUnpackedSize(data: Uint8Array): number | null {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let eocd = data.length - 22; eocd >= Math.max(0, data.length - 65557); eocd--) {
        if (view.getUint32(eocd, true) !== 0x06054b50) continue
        let at = view.getUint32(eocd + 16, true)
        let total = 0
        for (let n = view.getUint16(eocd + 10, true); n > 0; n--) {
            if (at + 46 > data.length || view.getUint32(at, true) !== 0x02014b50) return null
            const size = view.getUint32(at + 24, true)
            if (size === 0xffffffff) return Infinity
            total += size
            at +=
                46 +
                view.getUint16(at + 28, true) +
                view.getUint16(at + 30, true) +
                view.getUint16(at + 32, true)
        }
        return total
    }
    return null
}

/** Throws when the bytes are not a workbook, so the caller can fall back to download. */
export function parseWorkbook(bytes: ArrayBuffer | Uint8Array): Workbook {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    // SheetJS also reads plain text as a one-column sheet; a renamed text file is not a workbook.
    if (!startsWith(data, ZIP_MAGIC) && !startsWith(data, CFB_MAGIC))
        throw new Error("not a workbook")
    if (startsWith(data, ZIP_MAGIC)) {
        const unpacked = zipUnpackedSize(data)
        if (unpacked === null) throw new Error("not a workbook")
        if (unpacked > MAX_UNPACKED_BYTES || unpacked > MAX_UNPACK_RATIO * data.length)
            throw new UnpackTooLarge(unpacked)
    }
    const book = read(data, {
        type: "array",
        cellFormula: true,
        cellNF: true,
        sheetStubs: true,
        sheetRows: ROW_CAP + 1,
    })
    return {sheets: book.SheetNames.map((name) => readSheet(name, book.Sheets[name]))}
}
