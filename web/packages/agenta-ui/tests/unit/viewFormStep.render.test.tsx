// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {PaneFooter} from "../../src/shell/pane"
import {
    defineView,
    useViewForm,
    useViewHeader,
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

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe("two parts of a view that report in turn", () => {
    const Part = ({label}: {label: string}) => {
        useViewHeader({
            actions: [
                {
                    key: label,
                    label: `${label} action`,
                    icon: null,
                    display: "button",
                    onSelect: () => undefined,
                },
            ],
        })
        useViewStep({title: `${label} step`, onBack: () => undefined})
        return <span>{label} part</span>
    }
    const swapView: ViewDef<Record<string, never>> = defineView({
        id: "test.swapParts",
        apply: "immediate",
        Component: () => {
            const [loaded, setLoaded] = useState(false)
            useViewTitle("app")
            return (
                <div>
                    <span>view body</span>
                    <button onClick={() => setLoaded(true)}>load</button>
                    {loaded ? (
                        <Part key="form" label="Connect" />
                    ) : (
                        <Part key="wait" label="Wait" />
                    )}
                </div>
            )
        },
    })

    it("keeps the header and the step of the new part when the old part leaves", async () => {
        await openIn(swapView)
        await act(async () => screen.getByText("load").click())
        expect(screen.getByRole("button", {name: "Connect action"})).toBeTruthy()
        expect(screen.getByText("Connect step")).toBeTruthy()
    })
})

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

    it("a body that replaces another in one commit keeps its own form", async () => {
        const First = ({onNext}: {onNext: () => void}) => {
            useViewForm({dirty: false, blocked: null, saveLabel: "First", save: async () => true})
            return (
                <>
                    <span>view body</span>
                    <button onClick={onNext}>next</button>
                </>
            )
        }
        const Second = () => {
            useViewForm({dirty: true, blocked: null, saveLabel: "Second", save: async () => true})
            return null
        }
        const view = defineView<Record<string, never>>({
            id: "test.swap",
            apply: "on_save",
            Component: () => {
                const [next, setNext] = useState(false)
                return next ? <Second /> : <First onNext={() => setNext(true)} />
            },
        })
        await openIn(view)
        await act(async () => screen.getByText("next").click())
        const primary = screen.getByRole<HTMLButtonElement>("button", {name: "Second"})
        expect(primary.disabled).toBe(false)
    })

    it("a blocked primary says why in its tooltip, and has no line on a phone", async () => {
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        )
        const view = makeView(() => ({}))
        await openIn(view)
        const primary = screen.getByRole("button", {name: "Save"})
        expect(primary.getAttribute("aria-disabled")).toBe("true")
        expect(screen.queryByText("Pick a file")).toBeNull()
        await act(async () => primary.focus())
        expect((await screen.findByRole("tooltip")).textContent).toBe("Pick a file")
        cleanup()
        await openIn(view, "phone")
        expect(screen.queryByText("Pick a file")).toBeNull()
    })

    it("only the top view draws a footer of its own, and Back gives it back", async () => {
        const child = defineView<Record<string, never>>({
            id: "test.child",
            apply: "immediate",
            Component: () => (
                <>
                    <span>child body</span>
                    <PaneFooter>child action</PaneFooter>
                </>
            ),
        })
        const parent = defineView<Record<string, never>>({
            id: "test.parent",
            apply: "immediate",
            Component: ({nav}) => (
                <>
                    <span>view body</span>
                    <button onClick={() => void nav.push?.(child, {}, {kind: "project"})}>
                        next
                    </button>
                    <PaneFooter>parent action</PaneFooter>
                </>
            ),
        })
        await openIn(parent)
        expect(screen.getByText("parent action")).toBeTruthy()
        await act(async () => screen.getByText("next").click())
        await screen.findByText("child action")
        expect(screen.queryByText("parent action")).toBeNull()
        await act(async () => screen.getAllByRole("button", {name: /^Back/})[0].click())
        expect(await screen.findByText("parent action")).toBeTruthy()
        expect(screen.queryByText("child action")).toBeNull()
    })
})
