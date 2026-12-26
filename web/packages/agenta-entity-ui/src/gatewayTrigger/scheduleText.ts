import type {ScheduleText} from "@agenta/entities/gatewayTrigger"
import {createEnglishT, createT, formatLocale} from "@agenta/i18n"
import scheduleTextCatalog from "@agenta/i18n/catalogs/entityUi.scheduleText"

const tNow = createT(scheduleTextCatalog)
const tEnglish = createEnglishT(scheduleTextCatalog)
type ScheduleT = typeof tNow

// 1970-01-04 was a Sunday, so day `d` (0 = Sunday, cron convention) is that date plus `d` days.
const weekday = (day: number, locale: string, width: "short" | "long") =>
    new Intl.DateTimeFormat(locale, {weekday: width, timeZone: "UTC"}).format(
        Date.UTC(1970, 0, 4 + day),
    )

/** The day of a planned run: "Fri, Nov 20". */
export const nextRunDate = (date: Date) =>
    new Intl.DateTimeFormat(formatLocale() ?? "en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
    }).format(date)

/** `locale` undefined means English. */
const buildScheduleText = (t: ScheduleT, locale: string | undefined): ScheduleText => {
    const intlLocale = locale ?? "en-US"
    const relative = new Intl.RelativeTimeFormat(intlLocale, {numeric: "always"})
    const list = new Intl.ListFormat(locale ?? "en-GB", {type: "conjunction"})
    const plainList = new Intl.ListFormat(locale ?? "en-GB", {type: "conjunction", style: "narrow"})
    return {
        everyHours: (count, minute) => t("entityUi.scheduleText.everyHours", {count, minute}),
        everyDay: t("entityUi.scheduleText.everyDay"),
        weekdays: t("entityUi.scheduleText.weekdays"),
        everyWeekday: (day) => t("entityUi.scheduleText.everyWeekday", {day}),
        onDays: (days) => t("entityUi.scheduleText.onDays", {days}),
        dayOfMonth: (day) => t("entityUi.scheduleText.dayOfMonth", {day}),
        dayShort: (day) => weekday(day, intlLocale, "short"),
        dayLong: (day) => weekday(day, intlLocale, "long"),
        join: (items) => list.format(items),
        enumerate: (items) => plainList.format(items),
        atTimesUtc: (cadence, times) => t("entityUi.scheduleText.atTimesUtc", {cadence, times}),
        nextRun: (date, time) =>
            t("entityUi.scheduleText.nextRun", {date: nextRunDate(date), time}),
        relative: (value, unit) => relative.format(value, unit),
        everyMinute: t("entityUi.scheduleText.everyMinute"),
        everyMinutes: (minutes) => t("entityUi.scheduleText.everyMinutes", {minutes}),
        raw: (expression) => t("entityUi.scheduleText.raw", {expression}),
    }
}

/** The schedule words in the active language, for display only. */
export const scheduleTextNow = (): ScheduleText => buildScheduleText(tNow, formatLocale())

/** The schedule words in English, for a name saved to the API. Never use it for display. */
export const englishScheduleText = (): ScheduleText => buildScheduleText(tEnglish, undefined)
