// @vitest-environment jsdom
/**
 * The event picker: a page of events loads at the end of the list, the pages of a search on their
 * own; and a pick in progress survives a window that crosses the phone edge.
 */
import {useState} from "react"

import {triggerEventsSearchAtom} from "@agenta/entities/gatewayTrigger"
import {PaneLayoutProvider, type PaneLayout} from "@agenta/ui/pane"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

const catalog = vi.hoisted(() => ({requestMore: vi.fn(), hasNextPage: true}))
vi.mock("@agenta/entities/gatewayTrigger", async (importOriginal) => {
    return {
        ...(await importOriginal<typeof import("@agenta/entities/gatewayTrigger")>()),
        useTriggerCatalogEvents: () => ({
            events: [{key: "STAR_ADDED", name: "Star added"}],
            isLoading: false,
            failed: false,
            retrying: false,
            isFetchingNextPage: false,
            ...catalog,
        }),
    }
})

import {EventList} from "../../../packages/agenta-automation-ui/src/pickers/EventList"
import {PickerOverlay} from "../../../packages/agenta-automation-ui/src/pickers/PickerOverlay"

let intersect: IntersectionObserverCallback | null = null
beforeEach(() => {
    catalog.requestMore.mockReset()
    intersect = null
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
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    vi.stubGlobal(
        "DOMRect",
        class {
            constructor(
                public x: number,
                public y: number,
                public width: number,
                public height: number,
            ) {}
        },
    )
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const list = (search: string) => {
    const store = createStore()
    store.set(triggerEventsSearchAtom, search)
    render(
        <Provider store={store}>
            <EventList
                integrationKey="github"
                appLabel="GitHub"
                place={{kind: "picker", searchField: null}}
                search={search}
                onPick={vi.fn()}
            />
        </Provider>,
    )
}

it("asks for the next page only when the end of the list shows", () => {
    list("")
    expect(catalog.requestMore).not.toHaveBeenCalled()
    act(() =>
        intersect?.(
            [{isIntersecting: true} as IntersectionObserverEntry],
            {} as IntersectionObserver,
        ),
    )
    expect(catalog.requestMore).toHaveBeenCalledTimes(1)
})

it("looks through every page of a search on its own", () => {
    list("refund")
    expect(catalog.requestMore).toHaveBeenCalledTimes(1)
})

it("keeps a pick in progress when the window crosses the phone edge", () => {
    const Step = () => {
        const [step, setStep] = useState("browse")
        return <button onClick={() => setStep("filters")}>{step}</button>
    }
    const picker = (layout: PaneLayout) => (
        <PaneLayoutProvider layout={layout}>
            <PickerOverlay
                open
                onOpenChange={vi.fn()}
                title="Runs when"
                trigger={<button>open</button>}
                phoneFooter={<button>Cancel</button>}
            >
                <Step />
            </PickerOverlay>
        </PaneLayoutProvider>
    )
    const {rerender} = render(picker({kind: "page"}))
    fireEvent.click(screen.getByText("browse"))
    rerender(picker({kind: "phone"}))
    expect(screen.getByText("filters")).toBeTruthy()
    expect(screen.getByText("Cancel")).toBeTruthy()
    rerender(picker({kind: "page"}))
    expect(screen.getByText("filters")).toBeTruthy()
})
