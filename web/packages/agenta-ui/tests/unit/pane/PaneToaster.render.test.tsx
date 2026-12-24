// @vitest-environment jsdom
import {useState} from "react"

import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {PaneShell, usePaneToast} from "../../../src/shell/pane"

afterEach(cleanup)

const Row = ({onUndo, onRemove}: {onUndo: () => void; onRemove: () => void}) => {
    const {show} = usePaneToast()
    return (
        <button
            onClick={() => {
                show({
                    kind: "success",
                    text: "Subagent removed",
                    action: {label: "Undo", onSelect: onUndo},
                })
                onRemove()
            }}
        >
            remove
        </button>
    )
}

describe("usePaneToast", () => {
    it("shows in its own pane, outlives the row that raised it, and Undo runs once", async () => {
        const onUndo = vi.fn()
        const List = () => {
            const [shown, setShown] = useState(true)
            return shown ? <Row onUndo={onUndo} onRemove={() => setShown(false)} /> : <p>empty</p>
        }
        render(
            <>
                <div data-testid="other">
                    <PaneShell layout={{kind: "page"}}>other pane</PaneShell>
                </div>
                <div data-testid="pane">
                    <PaneShell layout={{kind: "page"}}>
                        <List />
                    </PaneShell>
                </div>
            </>,
        )
        fireEvent.click(screen.getByText("remove"))
        expect(await screen.findByText("Subagent removed")).toBeTruthy()
        expect(screen.getByText("empty")).toBeTruthy()
        expect(screen.getByTestId("pane").textContent).toContain("Subagent removed")
        expect(screen.getByTestId("other").textContent).not.toContain("Subagent removed")
        fireEvent.click(screen.getByRole("button", {name: "Undo"}))
        await waitFor(() => expect(screen.queryByText("Subagent removed")).toBeNull())
        expect(onUndo).toHaveBeenCalledOnce()
    })
})
