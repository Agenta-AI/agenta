/** @vitest-environment jsdom */
import {act, type ComponentProps} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {TableDisplayMenu} from "../../src/data/infinite-virtual-table/view/TableDisplayMenu"
import {useTableView} from "../../src/data/infinite-virtual-table/view/useTableView"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
beforeEach(() => {
    vi.useFakeTimers()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vi.useRealTimers()
})

const openMenu = (trigger: Element | undefined) =>
    act(async () => {
        const node = trigger as HTMLElement | undefined
        node?.focus()
        node?.dispatchEvent(
            new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}),
        )
        await vi.advanceTimersByTimeAsync(50)
    })
const menuItem = (text: string) =>
    [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
        .reverse()
        .find((node) => node.textContent?.trim().startsWith(text))
const displayButton = () =>
    [...host.querySelectorAll("button")].find((node) => node.textContent === "Display")

const render = (props: Partial<ComponentProps<typeof TableDisplayMenu>> = {}) => {
    const handlers = {onDensity: vi.fn(), onRowHeight: vi.fn(), onResetWidths: vi.fn()}
    act(() =>
        root.render(
            <TableDisplayMenu
                density="compact"
                rowHeight="short"
                hiddenCount={3}
                columns={<div>Columns panel</div>}
                {...handlers}
                {...props}
            />,
        ),
    )
    return handlers
}

describe("TableDisplayMenu", () => {
    it("resets the widths from its item", async () => {
        const handlers = render()
        await openMenu(displayButton())
        await act(async () => {
            menuItem("Reset column widths")?.click()
            await vi.advanceTimersByTimeAsync(50)
        })
        expect(handlers.onResetWidths).toHaveBeenCalledOnce()
    })
})

describe("useTableView", () => {
    const View = ({storageKey}: {storageKey: string}) => {
        const [view, update] = useTableView(storageKey, (raw) => raw as {n: number}, {n: 0})
        return (
            <button type="button" onClick={() => update((current) => ({n: current.n + 1}))}>
                {view.n}
            </button>
        )
    }

    it("saves a change at once under its key and reads it back", () => {
        window.localStorage.clear()
        act(() => root.render(<View storageKey="agenta:test:a" />))
        act(() => host.querySelector("button")!.click())
        expect(window.localStorage.getItem("agenta:test:a")).toBe('{"n":1}')
        act(() => root.render(<View storageKey="agenta:test:b" />))
        expect(host.textContent).toBe("0")
        act(() => root.render(<View storageKey="agenta:test:a" />))
        expect(host.textContent).toBe("1")
    })
})
