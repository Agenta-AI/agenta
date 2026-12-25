import {
    CustomSecretFormat,
    type CustomSecretContent,
    type CustomSecretFormat as CustomSecretFormatType,
} from "@agenta/entities/secret"

import {isNumberMissing, rowsToObject, type KvRow} from "./primitives"

/** What Save sends for the value: the stored one, a new one, or nothing yet. */
export type SecretContent =
    | {kind: "keep"}
    | {kind: "replace"; content: NonNullable<CustomSecretContent>}
    | {kind: "incomplete"}

/** Trimmed keys that name more than one row. */
export const duplicateRowKeys = (rows: KvRow[]): Set<string> => {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const row of rows) {
        const key = row.key.trim()
        if (!key) continue
        if (seen.has(key)) duplicates.add(key)
        seen.add(key)
    }
    return duplicates
}

/** Decide whether a write-only secret is preserved or deliberately replaced. */
export const readSecretContent = ({
    format,
    originalFormat,
    valueHidden,
    replacementSupplied,
    textValue,
    kvRows,
}: {
    format: CustomSecretFormatType
    originalFormat: CustomSecretFormatType
    valueHidden: boolean
    replacementSupplied: boolean
    textValue: string
    kvRows: KvRow[]
}): SecretContent => {
    if (valueHidden && !replacementSupplied) {
        // The stored value has the other format, so it cannot be kept.
        return format === originalFormat ? {kind: "keep"} : {kind: "incomplete"}
    }
    if (format === CustomSecretFormat.Text) {
        return textValue.trim() ? {kind: "replace", content: textValue} : {kind: "incomplete"}
    }
    if (kvRows.some(isNumberMissing)) return {kind: "incomplete"}
    const content = rowsToObject(kvRows)
    if (duplicateRowKeys(kvRows).size > 0 || Object.keys(content).length === 0)
        return {kind: "incomplete"}
    return {kind: "replace", content}
}
