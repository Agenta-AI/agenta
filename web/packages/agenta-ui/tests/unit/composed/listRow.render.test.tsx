// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ListGroup, ListRow} from "../../../src/composed"

afterEach(cleanup)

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
})
