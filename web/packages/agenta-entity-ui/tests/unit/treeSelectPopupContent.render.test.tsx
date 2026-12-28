/** The tree popup shows one message at a time while its lists load. */
import {act, createElement} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {mode} = vi.hoisted(() => ({
    mode: {
        treeData: [] as unknown[],
        isLoadingParents: false,
        isLoadingChildren: false,
    },
}))

vi.mock("../../src/selection/hooks", () => ({
    useTreeSelectMode: () => ({
        treeData: mode.treeData,
        handleSelect: vi.fn(),
        searchTerm: "",
        setSearchTerm: vi.fn(),
        expandedKeys: ["variant-1"],
        setExpandedKeys: vi.fn(),
        isLoadingParents: mode.isLoadingParents,
        isLoadingChildren: mode.isLoadingChildren,
        parentsError: null,
        adapter: {emptyMessage: "No applications found", loadingMessage: "Loading applications…"},
    }),
}))

import {TreeSelectPopupContent} from "../../src/selection/components/UnifiedEntityPicker/variants/TreeSelectPopupContent"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: Root
let host: HTMLDivElement

const render = (props: Record<string, unknown> = {}) =>
    act(() => {
        root.render(
            createElement(TreeSelectPopupContent, {
                adapter: {} as never,
                onSelect: vi.fn(),
                showSearch: false,
                ...props,
            }),
        )
    })

beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    mode.treeData = []
    mode.isLoadingParents = false
    mode.isLoadingChildren = false
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

describe("TreeSelectPopupContent", () => {
    it("While the lists load it shows the loading line only, not the empty message", () => {
        mode.isLoadingChildren = true
        render()
        expect(host.textContent).toContain("Loading applications…")
        expect(host.textContent).not.toContain("No applications found")
    })

    it("Once loaded with nothing, it shows the empty message", () => {
        render()
        expect(host.textContent).toContain("No applications found")
    })
})
