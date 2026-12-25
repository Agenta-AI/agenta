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

vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)
Element.prototype.scrollIntoView = () => undefined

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

describe("the run times", () => {
    afterEach(cleanup)

    const show = (cron: string) => {
        const onChange = vi.fn()
        const Panel = () => (
            <ScheduleBuilderPanel value={cron} controls={useScheduleBuilder(cron, onChange)} />
        )
        render(<Panel />)
        return onChange
    }

    it("Add picks a time that fits the schedule", () => {
        const onChange = show("0 9,17 * * *")
        fireEvent.click(screen.getByRole("button", {name: "Add"}))
        expect(onChange).toHaveBeenCalledWith("0 9,10,17 * * *")
        expect(screen.queryByRole("alert")).toBeNull()
    })

    it("refuse a time that needs a second schedule, with the reason", () => {
        const onChange = show("0 9,17 * * *")
        fireEvent.click(screen.getByRole("button", {name: /^Run time 17:00/}))
        // 17:25 beside 09:00 would also run at 09:25 and 17:00.
        fireEvent.click(screen.getByRole("button", {name: "25"}))
        expect(screen.getByRole("alert").textContent).toContain("17:25")
        expect(onChange).not.toHaveBeenCalled()
    })
})
