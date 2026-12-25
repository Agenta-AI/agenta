import {formatDate} from "@agenta/i18n"

/** "Nov 12, 2026" in the reader's language; a dash when the value is missing or not a date. */
export const formatDay = (value?: string | null): string => {
    const time = value ? Date.parse(value) : Number.NaN
    return Number.isNaN(time) ? "—" : formatDate(time, {dateStyle: "medium"})
}
