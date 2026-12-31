// @vitest-environment jsdom
/** The run history loads pages at its end, keeps its runs when a page fails, and offers Run now. */
import {AutomationRunHistory, type Automation} from "@agenta/automation-ui"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const pages = vi.hoisted(() => ({
    failed: false,
    retrying: false,
    isLoading: false,
    deliveries: [] as unknown[],
    hasMore: false,
    loadingMore: false,
    loadMore: vi.fn(),
    retry: vi.fn(),
}))

vi.mock("@agenta/entities/gatewayTrigger", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTrigger")>()),
    useTriggerDeliveries: () => ({
        deliveries: pages.deliveries,
        count: pages.deliveries.length,
        isLoading: false,
        failed: false,
        retrying: false,
        refetch: vi.fn(),
    }),
    useTriggerDeliveryPages: () => ({...pages}),
}))

const automation = {
    id: "sch-1",
    kind: "schedule",
    name: "Daily summary",
    agentId: "agent-1",
    isActive: true,
    raw: {data: {}},
} as unknown as Automation
const run = (n: number) => ({
    id: `d-${n}`,
    event_id: `evt-${n}`,
    schedule_id: "sch-1",
    created_at: new Date(Date.now() - n * 60_000).toISOString(),
    status: {type: "success", code: "200"},
    data: {session_id: `ses-${n}`},
})

let intersect: IntersectionObserverCallback | null = null
const reachEnd = () =>
    act(() =>
        intersect?.(
            [{isIntersecting: true} as IntersectionObserverEntry],
            {} as IntersectionObserver,
        ),
    )

beforeEach(() => {
    Object.assign(pages, {
        deliveries: [],
        hasMore: false,
        loadingMore: false,
        failed: false,
        retrying: false,
        isLoading: false,
    })
    pages.loadMore.mockReset()
    pages.retry.mockReset()
    intersect = null
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    vi.stubGlobal(
        "IntersectionObserver",
        class {
            constructor(callback: IntersectionObserverCallback) {
                intersect = callback
            }
            observe() {}
            disconnect() {}
        },
    )
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const element = (blockedReason?: string, onRun = vi.fn()) => (
    <AutomationRunHistory
        automation={automation}
        canFilter={false}
        runNow={{onRun, busy: false, blockedReason}}
        selectedId={null}
        onOpenRun={vi.fn()}
    />
)

describe("the run history", () => {
    it("asks for the next page at the end, also with no run loaded yet", () => {
        pages.deliveries = [run(1)]
        pages.hasMore = true
        render(element())
        reachEnd()
        expect(pages.loadMore).toHaveBeenCalledTimes(1)
    })

    it("asks again once a page finishes, though the rows did not change", () => {
        pages.deliveries = [run(1)]
        pages.hasMore = true
        pages.loadingMore = true
        const {rerender} = render(element())
        // No observer while a page loads.
        expect(intersect).toBeNull()
        pages.loadingMore = false
        rerender(element())
        reachEnd()
        expect(pages.loadMore).toHaveBeenCalledTimes(1)
    })

    it("keeps the loaded runs when a page fails, and retries it", () => {
        pages.deliveries = [run(1), run(2)]
        pages.hasMore = true
        pages.failed = true
        render(element())
        expect(screen.getAllByText(/^\d\d:\d\d/).length).toBe(2)
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(pages.retry).toHaveBeenCalledTimes(1)
    })

    it("keeps a failed first read on screen, with a busy Retry, while it reads again", () => {
        Object.assign(pages, {failed: true, isLoading: true, retrying: true})
        render(element())
        expect(screen.getByRole("alert")).toBeTruthy()
        expect(screen.getByRole("button", {name: "Retrying"}).getAttribute("aria-busy")).toBe(
            "true",
        )
    })

    it("keeps the focus in the view when Retry gives its place to the runs", () => {
        const inView = () => (
            <div tabIndex={-1} data-view-top="" data-testid="view">
                {element()}
            </div>
        )
        pages.failed = true
        const {rerender} = render(inView())
        screen.getByRole("button", {name: "Retry"}).focus()
        Object.assign(pages, {failed: false, deliveries: [run(1)]})
        rerender(inView())
        expect(document.activeElement).toBe(screen.getByTestId("view"))
    })

    it("runs from the empty history, unless something blocks it", () => {
        const onRun = vi.fn()
        const {rerender} = render(element(undefined, onRun))
        fireEvent.click(screen.getByRole("button", {name: "Run now"}))
        expect(onRun).toHaveBeenCalledTimes(1)
        rerender(element("Save first", onRun))
        fireEvent.click(screen.getByRole("button", {name: "Run now"}))
        expect(onRun).toHaveBeenCalledTimes(1)
    })

    it("puts a run with no readable date last, under Earlier", () => {
        pages.deliveries = [{...run(1), id: "bad", created_at: "not a date"}, run(2)]
        render(element())
        const headings = screen.getAllByRole("heading").map((heading) => heading.textContent)
        expect(headings).toHaveLength(2)
        expect(headings[1]).toBe("Earlier")
    })
})
