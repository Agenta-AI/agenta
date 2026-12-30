// @vitest-environment jsdom
/** While the Builder's code loads, its composer is on screen: it does not wait for the chat. */
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

// The code of the chat never arrives.
vi.mock("@/features/builder/BuilderPanel", () => new Promise(() => undefined))
vi.mock("@/features/builder/states/BuilderComposerLoading", () => ({
    BuilderComposerLoading: ({placeholder}: {placeholder: string}) => (
        <div data-testid="composer">{placeholder}</div>
    ),
}))

import {LazyBuilderPanel} from "@/features/builder/LazyBuilderPanel"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: Root
let container: HTMLDivElement

beforeEach(() => {
    container = document.createElement("div")
    root = createRoot(container)
})

afterEach(() => act(() => root.unmount()))

it("shows the composer before the code of the chat is there", async () => {
    await act(async () =>
        root.render(
            <LazyBuilderPanel
                subject={{kind: "agent", id: "a1", name: "Support"}}
                workspaceId="w"
                projectId="p"
                onClose={() => undefined}
                onPageHref={() => "/"}
            />,
        ),
    )
    await vi.waitFor(async () => {
        await act(async () => undefined)
        expect(container.querySelector("[data-testid=composer]")).not.toBeNull()
    })
    expect(container.querySelector("[role=status][aria-busy=true]")).not.toBeNull()
})
