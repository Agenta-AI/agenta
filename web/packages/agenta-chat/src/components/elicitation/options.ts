import {createT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import type {ElicitationStep} from "@agenta/shared/utils"

const tNow = createT(chatElicitationCatalog)

export interface OptionRow {
    /** The value picked, or null for the trailing "Other" row. */
    value: string | null
    label: string
    description?: string
}

/** Digits address the first nine rows; later rows keep their number but have no key. */
export const MAX_DIGIT_ROWS = 9

/** Whether this step's rows toggle (pick any) rather than pick (pick one). */
export const isMultiSelect = (step: ElicitationStep | null): boolean => step?.kind === "multiselect"

/** The rows a step offers, with its trailing "Other". Empty when nothing is pickable. */
export const optionRowsFor = (step: ElicitationStep | null): OptionRow[] => {
    if (!step) return []
    if (step.kind === "boolean")
        return [
            {value: "true", label: tNow("chat.elicitation.yes")},
            {value: "false", label: tNow("chat.elicitation.no")},
        ]
    if (step.kind !== "enum" && step.kind !== "multiselect") return []
    if (!step.options?.length) return []
    const rows: OptionRow[] = step.options.map((option) => ({
        value: option.value,
        label: option.label,
        ...(option.description ? {description: option.description} : {}),
    }))
    return step.allowOther ? [...rows, {value: null, label: tNow("chat.elicitation.other")}] : rows
}

/** The value a pick-one row stands for: a boolean for yes or no. */
export const rowValue = (step: ElicitationStep, row: OptionRow): unknown =>
    step.kind === "boolean" ? row.value === "true" : row.value

/** The picked options of a pick-any step, as row indexes. */
export const selectedRowsFor = (step: ElicitationStep | null, value: unknown): Set<number> => {
    const chosen = new Set<number>()
    if (!isMultiSelect(step) || !Array.isArray(value)) return chosen
    optionRowsFor(step).forEach((row, index) => {
        if (row.value !== null && (value as string[]).includes(row.value)) chosen.add(index)
    })
    return chosen
}

/** The row a pick-one value sits on; the Other row for typed text; -1 for none. */
export const selectedRowFor = (step: ElicitationStep | null, value: unknown): number => {
    const rows = optionRowsFor(step)
    if (!rows.length || isMultiSelect(step)) return -1
    if (step?.kind === "boolean") return typeof value === "boolean" ? (value ? 0 : 1) : -1
    const index = rows.findIndex((row) => row.value !== null && row.value === value)
    if (index >= 0) return index
    return typeof value === "string" && value.trim() !== "" && rows.at(-1)?.value === null
        ? rows.length - 1
        : -1
}

const listedValues = (step: ElicitationStep): Set<string> =>
    new Set((step.options ?? []).map((option) => option.value))

/** The text in the "Other" field: the value itself (pick one), or the one unlisted entry. */
export const otherTextFor = (
    step: ElicitationStep,
    value: unknown,
    otherActive: boolean,
): string => {
    if (!isMultiSelect(step)) return otherActive ? String(value ?? "") : ""
    const listed = listedValues(step)
    const picked = Array.isArray(value) ? (value as string[]) : []
    return picked.find((item) => !listed.has(item)) ?? ""
}

/** The answer after `text` is typed into "Other": on pick any it is one more entry. */
export const withOtherText = (step: ElicitationStep, value: unknown, text: string): unknown => {
    if (!isMultiSelect(step)) return text
    const listed = listedValues(step)
    const kept = (Array.isArray(value) ? (value as string[]) : []).filter((item) =>
        listed.has(item),
    )
    return text.trim() ? [...kept, text] : kept
}

/** Drops the last copy of `entry` from a pick-any answer. */
export const withoutEntry = (value: unknown, entry: string): string[] => {
    const picked = Array.isArray(value) ? (value as string[]) : []
    const at = entry ? picked.lastIndexOf(entry) : -1
    return at < 0 ? picked : [...picked.slice(0, at), ...picked.slice(at + 1)]
}
