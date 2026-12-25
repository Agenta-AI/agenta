// @vitest-environment jsdom
/** The schedule builder: its words for a cron, and a time that a cron cannot hold. */
import {describeSchedule} from "@agenta/entities/gatewayTrigger"
import {
    ScheduleBuilderPanel,
    scheduleTextNow,
    useScheduleBuilder,
} from "@agenta/entity-ui/gatewayTrigger"
import {cleanup, fireEvent, render, renderHook, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

const summaryOf = (cron: string) =>
    renderHook(() => useScheduleBuilder(cron, () => undefined)).result.current.summary

describe("the schedule summary", () => {
    it("describes a cron the builder cannot show, as the automation row does", () => {
        const summary = summaryOf("*/15 * * * *")
        expect(summary).toBe("Every 15 minutes (UTC)")
        expect(summary).toBe(describeSchedule("*/15 * * * *", scheduleTextNow()))
    })

    it("keeps the builder's words for a cron it can show", () => {
        expect(summaryOf("0 9 * * 1,2,3,4,5")).toBe("Weekdays at 09:00 UTC")
    })

    it("shows an invalid expression as typed", () => {
        expect(summaryOf("not a cron")).toBe("not a cron")
    })
})

describe("a time that needs a second schedule", () => {
    afterEach(cleanup)

    it("is refused with the reason, and the schedule keeps its times", () => {
        const onChange = vi.fn()
        const cron = "0 9,17 * * *"
        const Panel = () => (
            <ScheduleBuilderPanel value={cron} controls={useScheduleBuilder(cron, onChange)} />
        )
        render(<Panel />)
        // The first free slot, 09:05, would also run at 17:05.
        fireEvent.click(screen.getByRole("button", {name: "Add"}))
        expect(screen.getByRole("alert").textContent).toContain("09:05")
        expect(onChange).not.toHaveBeenCalled()
    })
})
