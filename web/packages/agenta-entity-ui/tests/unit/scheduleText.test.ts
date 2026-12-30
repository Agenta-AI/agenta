/**
 * The schedule words come from the entityUi.scheduleText catalog. The English text is shown and is
 * part of the automation name saved to the API (`englishScheduleText`), so it must not drift.
 */

import {
    defaultBuilderState,
    describeSchedule,
    formatNextRun,
    summarizeSchedule,
    type ScheduleText,
} from "@agenta/entities/gatewayTrigger"
import {activeLanguageAtom} from "@agenta/i18n"
import {getDefaultStore} from "jotai"
import {afterEach, describe, expect, it} from "vitest"

import {englishScheduleText, scheduleTextNow} from "../../src/gatewayTrigger/scheduleText"

// In English the display words and the saved words are the same, so both builders must pass.
describe.each([
    ["englishScheduleText", englishScheduleText],
    ["scheduleTextNow in English", scheduleTextNow],
])("%s", (_name, build: () => ScheduleText) => {
    it.each([
        ["0 9 * * *", "Every day at 09:00 UTC"],
        ["0 9,21 * * *", "Every day at 09:00 and 21:00 UTC"],
        ["0 9 * * 0-6", "Every day at 09:00 UTC"],
        ["0 9 * * 1-5", "Weekdays at 09:00 UTC"],
        ["0 16 * * 5", "Every Friday at 16:00 UTC"],
        ["0 9 * * 1,3", "Mon and Wed at 09:00 UTC"],
        ["0 9 * * 1,2,3,4,6", "Mon, Tue, Wed +2 at 09:00 UTC"],
        ["0 7 1 * *", "On day 1 at 07:00 UTC"],
        ["0 9 2,3,22 * *", "On day 2, 3 and 22 at 09:00 UTC"],
        ["0 9 1,11,13,17,31 * *", "On day 1, 11, 13 +2 at 09:00 UTC"],
        ["15 * * * *", "Every hour at :15"],
        ["15 */2 * * *", "Every 2 hours at :15"],
        ["* * * * *", "Every minute"],
        ["*/15 * * * *", "Every 15 minutes"],
        ["0 9 1,15 * 1", "0 9 1,15 * 1 (UTC)"],
        ["nonsense", "nonsense"],
    ])("describes %s as %s", (cron, words) => {
        expect(describeSchedule(cron, build())).toBe(words)
    })

    it("keeps a typed expression as it is", () => {
        const custom = {...defaultBuilderState("custom"), cron: "0 9 * * 1-5"}
        expect(summarizeSchedule(custom, build())).toBe("0 9 * * 1-5")
    })

    it("names the next run in UTC", () => {
        const text = build()
        // Mon 2026-08-10, 08:00 UTC.
        const from = new Date("2026-08-10T08:00:00.000Z")
        expect(formatNextRun("0 9 * * *", text, from)).toBe("Next run Mon, Aug 10, 09:00 UTC")
        expect(formatNextRun("0 9 * * 3", text, from)).toBe("Next run Wed, Aug 12, 09:00 UTC")
        expect(formatNextRun("not a cron", text, from)).toBe("")
    })

    it("gives a host the time that is left", () => {
        const from = new Date("2026-08-10T08:00:00.000Z")
        const text = {...build(), nextRun: (_date: Date, _time: string, left: string) => left}
        expect(formatNextRun("30 8 * * *", text, from)).toBe("in 30 minutes")
        expect(formatNextRun("0 9 * * *", text, from)).toBe("in 1 hour")
        expect(formatNextRun("0 9 * * 3", text, from)).toBe("in 2 days")
    })
})

describe("another language", () => {
    afterEach(() => getDefaultStore().set(activeLanguageAtom, "en"))

    it("does not change the English words of a saved name", () => {
        getDefaultStore().set(activeLanguageAtom, "ja-JP")
        expect(describeSchedule("0 9 * * 1,3", englishScheduleText())).toBe(
            "Mon and Wed at 09:00 UTC",
        )
    })

    it("lists days with the Japanese separator, not a comma", () => {
        getDefaultStore().set(activeLanguageAtom, "ja-JP")
        const words = describeSchedule("0 9 * * 1,2,3,4,6", scheduleTextNow())
        expect(words).toContain("、")
        expect(words).not.toContain(", ")
    })
})
