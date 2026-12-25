import {formatDate} from "@agenta/i18n"

const DAY = 24 * 60 * 60 * 1000

const startOfDay = (at: number) => {
    const day = new Date(at)
    day.setHours(0, 0, 0, 0)
    return day.getTime()
}

/**
 * When a group of messages started, as short as it can be read: the time today, the weekday and
 * time this week, the date this year, the date and year before.
 */
export const sentAtLabel = (at: number, now = Date.now()): string => {
    const time: Intl.DateTimeFormatOptions = {hour: "numeric", minute: "2-digit"}
    const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY)
    if (days <= 0) return formatDate(at, time)
    if (days < 7) return formatDate(at, {weekday: "short", ...time})
    if (new Date(at).getFullYear() === new Date(now).getFullYear())
        return formatDate(at, {month: "short", day: "numeric"})
    return formatDate(at, {month: "short", day: "numeric", year: "numeric"})
}
