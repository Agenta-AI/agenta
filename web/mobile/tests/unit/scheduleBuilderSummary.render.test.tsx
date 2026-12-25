// @vitest-environment jsdom
/** The schedule builder: its words for a cron, and the times that one cron can hold. */
import {useState} from "react"

import {describeSchedule} from "@agenta/entities/gatewayTrigger"
import {
    ScheduleBuilderPanel,
    scheduleTextNow,
    useScheduleBuilder,
} from "@agenta/entity-ui/gatewayTrigger"
import {cleanup, fireEvent, render, renderHook, screen, within} from "@testing-library/react"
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
        const Panel = () => {
            const [value, setValue] = useState(cron)
            const change = (next: string) => {
                onChange(next)
                setValue(next)
            }
            return (
                <ScheduleBuilderPanel value={value} controls={useScheduleBuilder(value, change)} />
            )
        }
        render(<Panel />)
        return onChange
    }
    const time = (at: string) => screen.getByRole("button", {name: `Run time ${at} (UTC)`})
    const pick = (hour: string, minute: string) => {
        const [hours, minutes] = [
            screen.getByRole("group", {name: "Hour"}),
            screen.getByRole("group", {name: "Min"}),
        ]
        fireEvent.click(within(hours).getByRole("button", {name: hour}))
        fireEvent.click(within(minutes).getByRole("button", {name: minute}))
    }

    it("take 09:00 and 17:00 a day", () => {
        const onChange = show("0 9 * * *")
        fireEvent.click(screen.getByRole("button", {name: "Add"}))
        expect(onChange).toHaveBeenLastCalledWith("0 9,10 * * *")
        fireEvent.click(time("10:00"))
        pick("17", "00")
        expect(onChange).toHaveBeenCalledTimes(1)
        fireEvent.click(time("10:00"))
        expect(onChange).toHaveBeenLastCalledWith("0 9,17 * * *")
        expect(screen.queryByRole("alert")).toBeNull()
    })

    it("refuse a time that needs a second schedule, or is there already, with the reason", () => {
        const onChange = show("0 9,17 * * *")
        fireEvent.click(time("17:00"))
        // 17:25 beside 09:00 would also run at 09:25 and 17:00.
        pick("17", "25")
        expect(screen.queryByRole("alert")).toBeNull()
        fireEvent.click(time("17:00"))
        expect(screen.getByRole("alert").textContent).toContain("09:00 and 17:25")
        fireEvent.click(time("17:00"))
        pick("09", "00")
        fireEvent.click(time("17:00"))
        expect(screen.getByRole("alert").textContent).toBe("09:00 is already in the schedule.")
        expect(onChange).not.toHaveBeenCalled()
        expect(time("17:00").textContent).toBe("17:00")
    })

    it("Enter sets the time under the keyboard, Escape sets nothing", () => {
        const onChange = show("0 9 * * *")
        fireEvent.click(time("09:00"))
        pick("11", "30")
        fireEvent.keyDown(screen.getByRole("group", {name: "Hour"}), {key: "Escape"})
        expect(screen.queryByRole("group", {name: "Hour"})).toBeNull()
        expect(onChange).not.toHaveBeenCalled()
        fireEvent.click(time("09:00"))
        const hours = screen.getByRole("group", {name: "Hour"})
        fireEvent.keyDown(within(hours).getByRole("button", {name: "12"}), {key: "Enter"})
        expect(onChange).toHaveBeenLastCalledWith("0 12 * * *")
        expect(screen.queryByRole("group", {name: "Hour"})).toBeNull()
    })
})
