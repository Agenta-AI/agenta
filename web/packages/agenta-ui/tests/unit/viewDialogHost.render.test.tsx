// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {defineView, useViewStep, useViewTitle, ViewDialogHost} from "../../src/shell/view-stack"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const draftView = defineView<object>({
    id: "test.draft",
    apply: "immediate",
    Component: () => {
        const [value, setValue] = useState("")
        const [inStep, setInStep] = useState(false)
        useViewTitle("New skill")
        useViewStep(inStep ? {title: "Upload", onBack: () => setInStep(false)} : null)
        return (
            <>
                <input aria-label="Name" value={value} onChange={(e) => setValue(e.target.value)} />
                <button onClick={() => setInStep(true)}>{inStep ? "in step" : "start step"}</button>
            </>
        )
    },
})

/** A window whose width the test changes. */
const stubWindow = () => {
    let compact = false
    const listeners = new Set<() => void>()
    vi.stubGlobal("matchMedia", () => ({
        get matches() {
            return compact
        },
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }))
    return (next: boolean) =>
        act(() => {
            compact = next
            listeners.forEach((listener) => listener())
        })
}

const open = (onClosed = () => undefined) =>
    render(
        <ViewDialogHost
            request={{view: draftView, params: {}, target: {kind: "project"}}}
            onClosed={onClosed}
        />,
    )

it("keeps the draft when the window crosses 640px, both ways", async () => {
    const setCompact = stubWindow()
    open()
    fireEvent.change(await screen.findByLabelText("Name"), {target: {value: "weekly-digest"}})
    setCompact(true)
    expect(document.querySelector("[data-pane-sheet]")).toBeTruthy()
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("weekly-digest")
    setCompact(false)
    expect(document.querySelector("[data-pane-sheet]")).toBeNull()
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("weekly-digest")
})

it("Escape goes back one step before it closes the dialog", async () => {
    stubWindow()
    open()
    fireEvent.click(await screen.findByText("start step"))
    fireEvent.keyDown(screen.getByRole("dialog"), {key: "Escape"})
    expect(await screen.findByText("start step")).toBeTruthy()
    fireEvent.keyDown(screen.getByRole("dialog"), {key: "Escape"})
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})
