// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ListGroup, ListRow} from "../../../src/composed"
import {COMPACT_WINDOW_QUERY, TOUCH_QUERY} from "../../../src/foundation/hooks/useWindowMatch"
import type {PaneLayout} from "../../../src/shell/pane"
import {renderInPane} from "../pane/paneTestUtils"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    document.head.querySelector("style[data-test]")?.remove()
})

describe("ListRow", () => {
    it("opens from the whole row, and its own controls do not open it", () => {
        const onOpen = vi.fn()
        const onChange = vi.fn()
        const onRemove = vi.fn()
        const {container} = render(
            <ListRow
                title="Zendesk"
                onOpen={onOpen}
                end={{kind: "switch", label: "Use Zendesk", checked: false, onChange}}
                actions={[{key: "remove", label: "Remove Zendesk", icon: null, onSelect: onRemove}]}
            />,
        )
        fireEvent.click(screen.getByRole("switch", {name: "Use Zendesk"}))
        fireEvent.click(screen.getByRole("button", {name: "Remove Zendesk"}))
        expect(onChange).toHaveBeenCalledWith(true)
        expect(onRemove).toHaveBeenCalledOnce()
        expect(onOpen).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole("button", {name: "Zendesk"}))
        expect(onOpen).toHaveBeenCalledOnce()
        // A control inside a control has no name a screen reader can trust.
        expect(container.querySelector("button button, [role=button] button")).toBeNull()
    })

    it("a row that is off does not open and says why", () => {
        const onOpen = vi.fn()
        render(<ListRow title="Slack" onOpen={onOpen} disabledReason="Ask an admin" />)
        fireEvent.click(screen.getByText("Slack"))
        expect(onOpen).not.toHaveBeenCalled()
    })

    it("an error takes the second line, in a one-line list too, with its action", () => {
        const onSelect = vi.fn()
        render(
            <ListGroup label="Integrations" lines={1}>
                <ListRow
                    title="Zendesk"
                    meta="ada@example.com"
                    end={{
                        kind: "error",
                        text: "Sign in again",
                        action: {label: "Reconnect", onSelect},
                    }}
                />
            </ListGroup>,
        )
        expect(screen.getByText("Sign in again")).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Reconnect"}))
        expect(onSelect).toHaveBeenCalledOnce()
    })

    it("a busy row names what runs", () => {
        render(<ListRow title="Zendesk" end={{kind: "busy", label: "Connecting"}} />)
        expect(screen.getByRole("status", {name: "Connecting"})).toBeTruthy()
    })

    it("opens while its name loads, also with nothing readable to show", () => {
        const onOpen = vi.fn()
        const row = (title: string | null, nameLoading: boolean) => (
            <ListRow title={title} nameLoading={nameLoading} mark="logo" onOpen={onOpen} />
        )
        const {container, rerender} = render(row(null, true))
        expect(container.textContent).toBe("")
        fireEvent.click(screen.getByRole("button"))
        rerender(row("linear_", true))
        expect(container.textContent).toBe("linear_")
        fireEvent.click(screen.getByRole("button", {name: "linear_"}))
        expect(onOpen).toHaveBeenCalledTimes(2)
        rerender(row("Linear", false))
        expect(container.textContent).toBe("logoLinear")
    })

    describe("its actions at rest", () => {
        const opacityAtRest = (layout: PaneLayout, matching: string[]) => {
            vi.stubGlobal("matchMedia", (query: string) => ({
                matches: matching.includes(query),
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            }))
            // As Tailwind writes them: a rule that follows the pane's size fails here.
            const style = document.createElement("style")
            style.dataset.test = ""
            style.textContent = `.opacity-0 {opacity: 0}
                [data-part-size=phone] .in-data-\\[part-size\\=phone\\]\\:opacity-100 {opacity: 1}`
            document.head.append(style)
            renderInPane(
                <ListRow
                    title="Zendesk"
                    actions={[{key: "remove", label: "Remove", icon: null, onSelect: vi.fn()}]}
                    menu={{
                        label: "Actions",
                        items: [{key: "run", label: "Run", onSelect: vi.fn()}],
                    }}
                />,
                layout,
            )
            return ["Remove", "Actions"].map((name) => {
                let node: HTMLElement | null = screen.getByRole("button", {name})
                while (node && getComputedStyle(node).opacity !== "0") node = node.parentElement
                return node ? "hidden" : "shown"
            })
        }

        it.each<[string, PaneLayout, string[], string]>([
            ["a wide docked pane", {kind: "docked", size: "regular"}, [], "hidden"],
            ["a 320px docked pane", {kind: "docked", size: "narrow"}, [], "hidden"],
            ["a phone window", {kind: "phone"}, [COMPACT_WINDOW_QUERY], "shown"],
            ["a tablet", {kind: "docked", size: "regular"}, [TOUCH_QUERY], "shown"],
        ])("%s", (_, layout, matching, expected) => {
            expect(opacityAtRest(layout, matching)).toEqual([expected, expected])
        })
    })
})
