/**
 * The fields of a JSON secret as the person edits them: the text and its type. The native value is
 * made on save, so a number that is half typed stays on screen and never becomes a 0.
 */
export const PRIMITIVE_TYPES = ["string", "number", "boolean", "null"] as const
export type PrimitiveType = (typeof PRIMITIVE_TYPES)[number]
export type PrimitiveValue = string | number | boolean | null

export interface KvRow {
    key: string
    type: PrimitiveType
    text: string
}

export const EMPTY_ROW: KvRow = {key: "", type: "string", text: ""}

const typeOf = (value: unknown): PrimitiveType => {
    if (value === null) return "null"
    if (typeof value === "number") return "number"
    return typeof value === "boolean" ? "boolean" : "string"
}

/** One row per field; none for a value that is not an object. */
export const objectToRows = (value: unknown): KvRow[] =>
    value && typeof value === "object" && !Array.isArray(value)
        ? Object.entries(value).map(([key, field]) => ({
              key,
              type: typeOf(field),
              text: field === null ? "" : String(field),
          }))
        : []

/** The row with another type. The text stays when the new type can read it. */
export const retypeRow = (row: KvRow, type: PrimitiveType): Pick<KvRow, "type" | "text"> => {
    switch (type) {
        case "string":
            return {type, text: row.text}
        case "number":
            if (row.type === "boolean") return {type, text: row.text === "true" ? "1" : "0"}
            return {type, text: isNumber(row.text) ? row.text : ""}
        case "boolean":
            if (row.type === "number") return {type, text: String(Number(row.text) !== 0)}
            return {type, text: String(row.text !== "" && row.text.toLowerCase() !== "false")}
        case "null":
            return {type, text: ""}
    }
}

const isNumber = (text: string): boolean => text.trim() !== "" && Number.isFinite(Number(text))

/** A named number field that does not hold a number yet. */
export const isNumberMissing = ({key, type, text}: KvRow): boolean =>
    key.trim() !== "" && type === "number" && !isNumber(text)

const valueOf = ({type, text}: KvRow): PrimitiveValue => {
    switch (type) {
        case "string":
            return text
        case "number":
            return Number(text)
        case "boolean":
            return text === "true"
        case "null":
            return null
    }
}

export const rowsToObject = (rows: KvRow[]): Record<string, PrimitiveValue> =>
    Object.fromEntries(
        rows.filter((row) => row.key.trim()).map((row) => [row.key.trim(), valueOf(row)]),
    )
