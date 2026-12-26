// @vitest-environment jsdom
/**
 * The Automations list of one agent: schedules first, then app triggers. One failed read says so
 * and keeps the other. The menu holds what the person may do, "Delete" asks first, and a refused
 * switch says so with a Retry that sends the same change.
 */
import {AutomationList, type Automation, type AutomationListLoad} from "@agenta/automation-ui"
import {PanePage} from "@agenta/ui/pane"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const calls = vi.hoisted(() => ({
    removeSchedule: vi.fn(),
    setScheduleActive: vi.fn(),
    toast: vi.fn(),
}))

vi.mock("@agenta/ui/pane", async (original) => {
    const toast = {show: calls.toast, dismiss: vi.fn()}
    return {
        ...(await original<typeof import("@agenta/ui/pane")>()),
        usePaneToast: () => toast,
    }
})
vi.mock("@agenta/entities/gatewayTrigger", async (original) => ({
    ...(await original<typeof import("@agenta/entities/gatewayTrigger")>()),
    useTriggerSchedule: () => ({
        remove: calls.removeSchedule,
        setActive: calls.setScheduleActive,
    }),
    useTriggerSubscription: () => ({
        remove: vi.fn(),
        refresh: vi.fn(),
        revoke: vi.fn(),
        setActive: vi.fn(),
    }),
    useTriggerConnectionsQuery: () => ({connections: []}),
    useTriggerCatalogIntegrations: () => ({integrations: []}),
    useTriggerDeliveries: () => ({deliveries: [], count: 0, isLoading: false}),
}))

// The menu and the tooltips measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)

const automation = (fields: Partial<Automation>): Automation =>
    ({
        id: "sch-1",
        kind: "schedule",
        name: "Daily summary",
        description: "",
        agentId: "agent-1",
        isActive: true,
        cron: "0 9 * * 1-5",
        eventKey: null,
        connectionId: null,
        updatedAt: null,
        raw: {name: "Daily summary", data: {}},
        ...fields,
    }) as unknown as Automation
const schedule = automation({})
const event = automation({
    id: "sub-1",
    kind: "event",
    name: "New Zendesk ticket",
    cron: null,
    eventKey: "ZENDESK_NEW_TICKET",
    raw: {name: "New Zendesk ticket", data: {event_key: "ZENDESK_NEW_TICKET"}} as never,
})
const ready = (value: Automation[]) => ({kind: "ready" as const, value})

beforeEach(() => {
    calls.removeSchedule.mockReset().mockResolvedValue(undefined)
    calls.setScheduleActive.mockReset().mockResolvedValue(undefined)
    calls.toast.mockReset()
})
afterEach(cleanup)

const show = (
    load: Partial<AutomationListLoad>,
    {canEdit = true, phone = false}: {canEdit?: boolean; phone?: boolean} = {},
) => {
    const host = {onOpen: vi.fn(), onOpenRuns: vi.fn(), onAdd: vi.fn()}
    render(
        <PanePage phone={phone}>
            <AutomationList
                load={{schedules: ready([]), events: ready([]), ...load}}
                canEdit={canEdit}
                runNow={{kind: "playground", revisionId: "rev-1"}}
                {...host}
            />
        </PanePage>,
    )
    return host
}
const headings = () => screen.queryAllByRole("heading").map((heading) => heading.textContent)
const openMenu = (name: string) => {
    fireEvent.keyDown(screen.getByRole("button", {name: `More actions for ${name}`}), {
        key: "Enter",
    })
    return screen.getAllByRole("menuitem").map((item) => item.textContent)
}

describe("the groups", () => {
    it("gives the focus of a deleted row to the next one", async () => {
        const second = automation({id: "sch-2", raw: {name: "Weekly review", data: {}} as never})
        const list = (schedules: Automation[]) => (
            <PanePage phone={false}>
                <AutomationList
                    load={{schedules: ready(schedules), events: ready([])}}
                    canEdit
                    runNow={{kind: "playground", revisionId: "rev-1"}}
                    onOpen={vi.fn()}
                    onOpenRuns={vi.fn()}
                    onAdd={vi.fn()}
                />
            </PanePage>
        )
        const {rerender} = render(list([schedule, second]))
        const [first, next] = [
            ...document.querySelectorAll<HTMLElement>("[data-fold] > [data-group-row]"),
        ]
        first.querySelector<HTMLElement>("button:last-of-type")?.focus()
        expect(first.contains(document.activeElement)).toBe(true)
        await act(async () => rerender(list([second])))
        expect(next.contains(document.activeElement)).toBe(true)
    })

    it("shows schedules before app triggers, and no empty group", () => {
        show({schedules: ready([schedule]), events: ready([event])})
        expect(headings()).toEqual(["Schedules", "App triggers"])
        cleanup()
        show({events: ready([event])})
        expect(headings()).toEqual(["App triggers"])
    })

    it("says No automations yet only when both reads answered", () => {
        show({})
        expect(screen.getByText("No automations yet")).toBeTruthy()
        cleanup()
        show({schedules: {kind: "loading"}})
        expect(screen.queryByText("No automations yet")).toBeNull()
    })

    it("keeps the group that loaded when the other fails, and retries the failed one", () => {
        const onRetry = vi.fn()
        show({schedules: {kind: "error", title: "", onRetry}, events: ready([event])})
        expect(screen.getByText("New Zendesk ticket")).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it("says once that the agent did not load", () => {
        const onRetry = vi.fn()
        const failed = {kind: "error" as const, title: "Could not load this agent.", onRetry}
        show({schedules: failed, events: failed})
        expect(screen.getAllByRole("alert")).toHaveLength(1)
        expect(screen.getByText("Could not load this agent.")).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it("says no access, with no Retry, when the server refused", () => {
        show({schedules: {kind: "no-access"}, events: ready([event])})
        expect(screen.getByText("You don’t have access")).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
    })

    it("adds the kind of the group", () => {
        const {onAdd} = show({schedules: ready([schedule]), events: ready([event])})
        const [, addEvent] = screen.getAllByRole("button", {name: "Add automation"})
        fireEvent.click(addEvent!)
        expect(onAdd).toHaveBeenCalledWith("event")
    })
})

describe("the row menu", () => {
    it("holds what an editor may do", () => {
        show({schedules: ready([schedule])})
        expect(openMenu("Daily summary")).toEqual([
            "Run now",
            "Run history",
            "Edit",
            "Switch off",
            "Delete",
        ])
    })

    it("adds Refresh and Revoke for an app trigger", () => {
        show({events: ready([event])})
        expect(openMenu("New Zendesk ticket")).toEqual([
            "Run now",
            "Run history",
            "Edit",
            "Switch off",
            "Refresh",
            "Revoke",
            "Delete",
        ])
    })

    it("keeps every row, all off, for an automation that is not saved", () => {
        show({events: ready([{...event, id: ""}])})
        expect(openMenu("New Zendesk ticket")).toHaveLength(7)
        const rows = screen.getAllByRole("menuitem")
        expect(rows.every((row) => row.getAttribute("aria-disabled") === "true")).toBe(true)
        expect(screen.getByRole("group", {name: "This automation is not saved yet"})).toBeTruthy()
    })

    it("draws no menu for a schedule that is not saved", () => {
        show({schedules: ready([automation({id: ""})])})
        expect(screen.queryByRole("button", {name: /More actions/})).toBeNull()
    })

    it("offers a viewer Run history only, and nothing to add", () => {
        show({schedules: ready([schedule])}, {canEdit: false})
        expect(screen.queryByRole("button", {name: "Add automation"})).toBeNull()
        expect(openMenu("Daily summary")).toEqual(["Run history"])
    })

    it("deletes after the question, and keeps the question when the delete fails", async () => {
        calls.removeSchedule.mockRejectedValueOnce(new Error("boom"))
        show({schedules: ready([schedule])})
        openMenu("Daily summary")
        fireEvent.click(screen.getByRole("menuitem", {name: "Delete"}))
        const confirm = await screen.findByRole("button", {name: "Delete"})
        expect(calls.removeSchedule).not.toHaveBeenCalled()
        await act(async () => fireEvent.click(confirm))
        expect(calls.removeSchedule).toHaveBeenCalledWith("sch-1")
        expect(screen.getByRole("alert").textContent).toContain("Could not delete this automation")
    })
})

describe("on a phone", () => {
    it("sends a refused switch again from Retry", async () => {
        calls.setScheduleActive.mockRejectedValueOnce(new Error("503"))
        show({schedules: ready([schedule])}, {phone: true})
        await act(async () => fireEvent.click(screen.getByRole("switch", {name: "Daily summary"})))
        expect(calls.setScheduleActive).toHaveBeenCalledWith("sch-1", false)
        const failed = calls.toast.mock.calls.at(-1)?.[0]
        expect(failed.kind).toBe("error")
        await act(async () => failed.action.onSelect())
        expect(calls.setScheduleActive).toHaveBeenCalledTimes(2)
        expect(calls.setScheduleActive).toHaveBeenLastCalledWith("sch-1", false)
    })

    it("adds from one button at the bottom", () => {
        const {onAdd} = show({schedules: ready([schedule])}, {phone: true})
        fireEvent.click(screen.getByRole("button", {name: "Add automation"}))
        expect(onAdd).toHaveBeenCalledWith("schedule")
    })

    it("has only the switch at the end of an editor's row", () => {
        show({schedules: ready([schedule])}, {phone: true})
        expect(screen.queryByRole("button", {name: /More actions/})).toBeNull()
    })

    it("adds from the label of an empty list, with no button at the bottom", () => {
        const {onAdd} = show({}, {phone: true})
        fireEvent.click(screen.getByRole("button", {name: "Add automation"}))
        expect(onAdd).toHaveBeenCalledWith("schedule")
    })

    it("gives a viewer no switch and no button", () => {
        show({schedules: ready([schedule])}, {phone: true, canEdit: false})
        expect(screen.queryByRole("switch")).toBeNull()
        expect(screen.queryByRole("button", {name: "Add automation"})).toBeNull()
    })
})
