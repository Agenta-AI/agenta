// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {PaneShell} from "../../src/shell/pane"
import {
    defineView,
    useViewForm,
    useViewStack,
    useViewStep,
    useViewTitle,
    ViewStackHost,
    type ViewDef,
} from "../../src/shell/view-stack"

import {openView} from "./pane/paneTestUtils"

afterEach(cleanup)

/** A view with no field: the stack focuses its container. */
const readView: ViewDef<Record<string, never>> = defineView({
    id: "test.read",
    apply: "immediate",
    Component: () => {
        useViewTitle("read")
        return <p>read body</p>
    },
})

/** A view whose job is a field: the field keeps the focus it took. */
const fieldView: ViewDef<Record<string, never>> = defineView({
    id: "test.field",
    apply: "immediate",
    Component: () => {
        useViewTitle("field")
        return <input aria-label="name" autoFocus />
    },
})

/** A view with an inner step: the header Back, and Escape, return to the list first. */
const stepView: ViewDef<Record<string, never>> = defineView({
    id: "test.step",
    apply: "immediate",
    Component: () => {
        const [inStep, setInStep] = useState(false)
        useViewTitle("history")
        useViewStep(inStep ? {title: "step", onBack: () => setInStep(false)} : null)
        return inStep ? (
            <button>step body</button>
        ) : (
            <button onClick={() => setInStep(true)}>open step</button>
        )
    },
})

/** A rich editor drops the focus on Escape. */
const editorView: ViewDef<Record<string, never>> = defineView({
    id: "test.editor",
    apply: "on_save",
    Component: () => {
        useViewTitle("editor")
        useViewForm({dirty: true, blocked: null, save: async () => true})
        return (
            <input
                aria-label="editor"
                autoFocus
                onKeyDown={(event) => event.key === "Escape" && event.currentTarget.blur()}
            />
        )
    },
})

const Root = () => {
    const stack = useViewStack()
    return (
        <div>
            <button onClick={() => void stack.open(readView, {}, {kind: "project"})}>
                open read
            </button>
            <button onClick={() => void stack.open(fieldView, {}, {kind: "project"})}>
                open field
            </button>
            <button onClick={() => void stack.open(editorView, {}, {kind: "project"})}>
                open editor
            </button>
            <button onClick={() => void stack.open(stepView, {}, {kind: "project"})}>
                open step view
            </button>
            {/* A menu item that opens a view: the menu's trigger gets focus back. */}
            <button id="menu-trigger">menu</button>
            <div role="menu" aria-labelledby="menu-trigger">
                <button
                    role="menuitem"
                    onClick={() => void stack.open(readView, {}, {kind: "project"})}
                >
                    menu open read
                </button>
            </div>
        </div>
    )
}

const renderHost = () =>
    render(
        <PaneShell layout={{kind: "docked", size: "regular"}}>
            <ViewStackHost rootTitle="Agent">
                <Root />
            </ViewStackHost>
        </PaneShell>,
    )

/** Click with the focus a real click gives the button. */
const press = async (label: string) => {
    const button = screen.getByText(label)
    button.focus()
    await act(async () => button.click())
}

const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, {key: "Escape"})

describe("ViewStackHost focus and Escape", () => {
    it("a pushed view takes focus, so Escape works at once", async () => {
        renderHost()
        await press("open read")
        await screen.findByText("read body")
        const view = openView()!
        await waitFor(() => expect(document.activeElement).toBe(view))
        escape()
        await waitFor(() => expect(screen.queryByText("read body")).toBeNull())
    })

    it("a view whose field autofocused keeps the focus on the field", async () => {
        renderHost()
        await press("open field")
        const field = await screen.findByLabelText("name")
        await waitFor(() => expect(document.activeElement).toBe(field))
    })

    it("Keep editing leaves the focus in the view, so the next Escape asks again", async () => {
        renderHost()
        await press("open editor")
        const field = await screen.findByLabelText("editor")
        await waitFor(() => expect(document.activeElement).toBe(field))
        escape()
        await screen.findByRole("alertdialog")
        expect(document.activeElement).toBe(screen.getByRole("button", {name: "Keep editing"}))
        escape()
        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
        await waitFor(() => expect(document.activeElement).toBe(openView()))
        escape()
        await screen.findByRole("alertdialog")
    })

    it("back returns focus to the element that opened the view", async () => {
        renderHost()
        await press("open read")
        await screen.findByText("read body")
        await act(async () => screen.getByRole("button", {name: "Back to Agent"}).click())
        await waitFor(() => expect(document.activeElement).toBe(screen.getByText("open read")))
    })

    it("a view opened from a menu item gives focus back to the menu's trigger", async () => {
        renderHost()
        await press("menu open read")
        await screen.findByText("read body")
        escape()
        await waitFor(() => expect(screen.queryByText("read body")).toBeNull())
        expect(document.activeElement).toBe(document.getElementById("menu-trigger"))
    })

    it("Escape goes back a step inside the view first, as the header Back does", async () => {
        renderHost()
        await press("open step view")
        await press("open step")
        expect(screen.getByText("step body")).toBeTruthy()
        screen.getByText("step body").focus()
        escape()
        await screen.findByText("open step")
        // Still in the view: only the step closed, and focus stays inside it.
        const view = openView()!
        await waitFor(() => expect(view.contains(document.activeElement)).toBe(true))
        escape()
        await waitFor(() => expect(openView()).toBeNull())
    })
})
