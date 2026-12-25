// @vitest-environment jsdom
/**
 * The agent's Automations page: the pane's list with a search and filters. The search keeps its
 * focus while the groups under it come and go, and a failed read never reads as "no match".
 */
import {useState} from "react"

import {
    AutomationCards,
    AutomationList,
    DEFAULT_AUTOMATION_LIST_VIEW,
    type Automation,
    type AutomationListLoad,
    type AutomationListView,
} from "@agenta/automation-ui"
import {PanePage} from "@agenta/ui/pane"
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("@agenta/entities/gatewayTrigger", async (original) => ({
    ...(await original<typeof import("@agenta/entities/gatewayTrigger")>()),
    useTriggerSchedule: () => ({remove: vi.fn(), setActive: vi.fn()}),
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
vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)
afterEach(cleanup)

const row = (id: string, name: string, fields: Partial<Automation> = {}) =>
    ({
        id,
        kind: "schedule",
        name,
        description: "",
        agentId: "agent-1",
        isActive: true,
        cron: "0 9 * * 1-5",
        eventKey: null,
        connectionId: null,
        updatedAt: null,
        raw: {name, data: {}},
        ...fields,
    }) as unknown as Automation
const digest = row("sch-1", "Weekday digest")
const report = row("sch-2", "Friday report", {isActive: false})
const triage = row("sub-1", "Urgent triage", {kind: "event", cron: null, eventKey: "NEW_TICKET"})
const ready = (value: Automation[]) => ({kind: "ready" as const, value})
const ALL = {schedules: ready([digest, report]), events: ready([triage])}

const Page = ({
    load = ALL,
    filters = {},
}: {
    load?: AutomationListLoad
    filters?: Partial<AutomationListView>
}) => {
    const [search, setSearch] = useState("")
    const [view, setView] = useState({...DEFAULT_AUTOMATION_LIST_VIEW, ...filters})
    return (
        <PanePage phone={false}>
            <AutomationList
                load={load}
                canEdit
                runNow={{kind: "session", run: vi.fn()}}
                onOpen={vi.fn()}
                onOpenRuns={vi.fn()}
                onAdd={vi.fn()}
                page={{
                    search,
                    onSearchChange: setSearch,
                    view,
                    onResetFilters: () => setView(DEFAULT_AUTOMATION_LIST_VIEW),
                }}
            />
        </PanePage>
    )
}
const names = () =>
    ["Weekday digest", "Friday report", "Urgent triage"].filter((name) => screen.queryByText(name))
const find = (value: string) => fireEvent.change(screen.getByRole("textbox"), {target: {value}})

it("keeps one search field, with its focus, while the groups change", () => {
    render(<Page />)
    const field = screen.getByRole("textbox")
    field.focus()
    find("urgent")
    expect(names()).toEqual(["Urgent triage"])
    expect(document.activeElement).toBe(field)
    find("refund")
    expect(screen.getByText("No automations match “refund”")).toBeTruthy()
    expect(document.activeElement).toBe(field)
    fireEvent.click(screen.getByRole("button", {name: "Clear search"}))
    expect(names()).toHaveLength(3)
    expect(screen.getByRole("textbox")).toBe(field)
})

it("narrows by status, and Reset filters shows all again", () => {
    render(<Page filters={{status: "paused", type: "event"}} />)
    expect(names()).toEqual([])
    fireEvent.click(screen.getByRole("button", {name: "Reset filters"}))
    expect(names()).toHaveLength(3)
})

it("groups by status across both kinds", () => {
    render(<Page filters={{group: "status"}} />)
    const headings = screen.getAllByRole("heading").map((heading) => heading.textContent)
    expect(headings).toHaveLength(2)
    expect(headings).toContain("Paused")
})

it("keeps the rows of one kind and names the failure of the other, in every view", () => {
    const load = {
        schedules: ready([digest]),
        events: {kind: "error" as const, title: "", onRetry: vi.fn()},
    }
    for (const filters of [
        {},
        {group: "status"},
        {mode: "grid"},
    ] as Partial<AutomationListView>[]) {
        render(<Page load={load} filters={filters} />)
        find("refund")
        expect(screen.queryByText("No automations match “refund”")).toBeNull()
        expect(screen.getByRole("button", {name: "Retry"})).toBeTruthy()
        cleanup()
    }
})

it("shows one centred block when nothing loaded, and Retry reads each failed thing once", () => {
    const failed = (onRetry: () => void) => ({kind: "error" as const, title: "", onRetry})
    const [schedules, events, agent] = [vi.fn(), vi.fn(), vi.fn()]
    const {rerender} = render(
        <Page load={{schedules: failed(schedules), events: failed(events)}} />,
    )
    const block = () => screen.getByRole("alert")
    expect(block().dataset.slot).toBe("empty")
    expect(block().textContent).toContain("Could not load automations")
    expect(screen.queryByRole("textbox")).toBeNull()
    fireEvent.click(screen.getByRole("button", {name: "Retry"}))
    expect(schedules).toHaveBeenCalledTimes(1)
    expect(events).toHaveBeenCalledTimes(1)
    // The agent under both lists did not load: one read, not two.
    rerender(<Page load={{schedules: failed(agent), events: failed(agent)}} />)
    fireEvent.click(screen.getByRole("button", {name: "Retry"}))
    expect(agent).toHaveBeenCalledTimes(1)
})

it("shows every automation at a phone width, where no List/Cards switch is on screen", () => {
    vi.stubGlobal("matchMedia", () => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }))
    const host = {
        canEdit: true,
        onOpen: vi.fn(),
        onOpenRuns: vi.fn(),
        onDelete: vi.fn(),
        runNow: {kind: "session" as const, run: vi.fn()},
        actions: {setActive: vi.fn(), refresh: vi.fn(), revoke: vi.fn(), remove: vi.fn()},
    }
    render(
        <AutomationCards
            groups={[{key: "all", label: null, automations: [digest, report]}]}
            host={host}
        />,
    )
    expect(names()).toEqual(["Weekday digest", "Friday report"])
    vi.stubGlobal("matchMedia", undefined)
})
