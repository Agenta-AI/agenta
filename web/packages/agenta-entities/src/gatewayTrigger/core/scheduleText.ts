/**
 * The words a schedule is described with. The schedule helpers take one of these; the UI layer
 * builds it from the translation catalog, in the active language for display or in English for a
 * name saved to the API.
 */
export interface ScheduleText {
    /** "Every hour at :15", "Every 2 hours at :15". */
    everyHours: (hours: number, minute: string) => string
    everyDay: string
    weekdays: string
    /** "Every Friday". */
    everyWeekday: (day: string) => string
    /** "On day 1 and 15"; `days` is the joined list. */
    onDays: (days: string) => string
    /** "1" in English, "1日" in Japanese. */
    dayOfMonth: (day: number) => string
    /** "Mon"; 0 = Sunday. */
    dayShort: (day: number) => string
    /** "Monday"; 0 = Sunday. */
    dayLong: (day: number) => string
    /** "a, b and c". */
    join: (items: string[]) => string
    /** "a, b, c": a plain list, with the separator of the language ("a、b、c" in Japanese). */
    enumerate: (items: string[]) => string
    /** "Weekdays at 09:00 UTC". */
    atTimesUtc: (cadence: string, times: string) => string
    /** "Next run Mon, Aug 17, 09:00 UTC"; `relative` is "in 2 days". */
    nextRun: (date: Date, time: string, relative: string) => string
    /** "in 2 days". */
    relative: (value: number, unit: "minute" | "hour" | "day") => string
    everyMinute: string
    everyMinutes: (minutes: string) => string
    /** An expression that has no words of its own. */
    raw: (expression: string) => string
}
