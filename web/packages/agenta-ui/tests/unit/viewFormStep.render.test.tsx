// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {
    defineView,
    useViewForm,
    useViewStack,
    useViewStep,
    useViewTitle,
    ViewStackHost,
    type ViewDef,
    type ViewForm,
    type ViewInnerStep,
} from "../../src/shell/view-stack"

import {here, renderInPane} from "./pane/paneTestUtils"

type Extra = Pick<ViewForm, "actionRow" | "cancel"> & {step?: ViewInnerStep}

/** A form view whose step fields come from a button, so a test can switch them on. */
const makeView = (step: (back: () => void) => Extra): ViewDef<Record<string, never>> =>
    defineView({
        id: "test.formStep",
        apply: "on_save",
        Component: () => {
            const [inStep, setInStep] = useState(false)
            useViewTitle("skill")
            const {step: innerStep, ...extra} = inStep ? step(() => setInStep(false)) : {}
            useViewStep(innerStep ?? null)
            useViewForm({
                dirty: false,
                blocked: "Pick a file",
                leaveDescription: "Unsaved",
                save: async () => true,
                ...extra,
            })
            return (
                <div>
                    <span>{inStep ? "in step" : "view body"}</span>
                    <button onClick={() => setInStep(true)}>start step</button>
                </div>
            )
        },
    })

const Opener = ({view}: {view: ViewDef<Record<string, never>>}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, {}, {kind: "project"})}>open</button>
}

const openIn = async (view: ViewDef<Record<string, never>>, kind: "page" | "phone" = "page") => {
    renderInPane(
        <ViewStackHost rootTitle="Agent">
            <Opener view={view} />
        </ViewStackHost>,
        {kind},
    )
    await act(async () => screen.getByText("open").click())
    expect(await screen.findByText("view body")).toBeTruthy()
}

afterEach(cleanup)

describe("ViewForm step fields", () => {
    it("by default the row shows Cancel and Save, and Cancel leaves the view", async () => {
        await openIn(makeView(() => ({})))
        await act(async () => screen.getByText("start step").click())
        expect(screen.getByRole("button", {name: "Save"})).toBeTruthy()
        await act(async () => screen.getByRole("button", {name: "Cancel"}).click())
        expect(screen.queryByText("in step")).toBeNull()
        expect(screen.getByText("open")).toBeTruthy()
    })

    it("actionRow false hides the row while the step lasts", async () => {
        await openIn(makeView(() => ({actionRow: false})))
        expect(screen.getByRole("button", {name: "Cancel"})).toBeTruthy()
        await act(async () => screen.getByText("start step").click())
        expect(screen.queryByRole("button", {name: "Cancel"})).toBeNull()
        expect(screen.queryByRole("button", {name: "Save"})).toBeNull()
    })

    it("nav.save runs the form's save and leaves the view", async () => {
        let saved = 0
        const view: ViewDef<Record<string, never>> = defineView({
            id: "test.navSave",
            apply: "on_save",
            actionRow: false,
            Component: ({nav}) => {
                useViewTitle("token")
                useViewForm({
                    dirty: true,
                    blocked: null,
                    leaveDescription: "Unsaved",
                    save: async () => {
                        saved += 1
                        return true
                    },
                })
                return <button onClick={() => void nav.save()}>connect</button>
            },
        })
        render(
            <ViewStackHost rootTitle="Agent">
                <Opener view={view} />
            </ViewStackHost>,
        )
        await act(async () => screen.getByText("open").click())
        await act(async () => (await screen.findByText("connect")).click())
        expect(saved).toBe(1)
        expect(screen.queryByText("connect")).toBeNull()
    })

    it("cancel runs in place of leaving the view", async () => {
        await openIn(makeView((back) => ({cancel: back})))
        await act(async () => screen.getByText("start step").click())
        expect(screen.getByText("in step")).toBeTruthy()
        await act(async () => screen.getByRole("button", {name: "Cancel"}).click())
        expect(screen.getByText("view body")).toBeTruthy()
    })

    it("a step is a crumb of its own, and the crumb of its view goes back to it", async () => {
        await openIn(makeView((onBack) => ({step: {title: "Upload", onBack}})))
        await here("skill")
        await act(async () => screen.getByText("start step").click())
        await here("Upload")
        await act(async () => screen.getByRole("button", {name: "Back to skill"}).click())
        expect(screen.getByText("view body")).toBeTruthy()
    })

    it("on a phone, a step's Back names the view it returns to, not the root", async () => {
        await openIn(
            makeView((onBack) => ({step: {title: "Upload", onBack}})),
            "phone",
        )
        expect(screen.getByRole("button", {name: "Back to Agent"})).toBeTruthy()
        await act(async () => screen.getByText("start step").click())
        expect(screen.queryByRole("button", {name: "Back to Agent"})).toBeNull()
        await act(async () => screen.getByRole("button", {name: "Back to skill"}).click())
        expect(screen.getByText("view body")).toBeTruthy()
    })
})
