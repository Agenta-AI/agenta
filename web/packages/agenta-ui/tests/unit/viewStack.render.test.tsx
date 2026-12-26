// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    defineView,
    useOptionalViewStack,
    useViewForm,
    useViewOpener,
    useViewStack,
    useViewTitle,
    ViewStackHost,
    type ViewDef,
    type ViewProps,
    type ViewSaveResult,
    type ViewStack,
    type ViewTarget,
} from "../../src/shell/view-stack"

import {crumb, here, openView, renderInPane} from "./pane/paneTestUtils"

afterEach(cleanup)

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}
const PROJECT: ViewTarget = {kind: "project"}

/** A deferred save the test resolves by hand. */
const deferred = () => {
    let resolve!: (ok: boolean) => void
    const promise = new Promise<boolean>((r) => (resolve = r))
    return {promise, resolve}
}

let saveImpl: () => Promise<ViewSaveResult> = async () => true
const seen: {target?: ViewTarget; push?: unknown}[] = []

const FormBody = ({params, target, nav}: ViewProps<{name: string}>) => {
    const [value, setValue] = useState("")
    useViewTitle(value || params.name)
    useViewForm({
        dirty: value !== "",
        blocked: value === "invalid" ? "Not valid" : null,
        save: () => saveImpl(),
        leaveDescription: `leave ${params.name}`,
    })
    seen.push({target, push: nav.push})
    return (
        <div>
            <label>
                {`field ${params.name}`}
                <input value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
            <button onClick={nav.cancel}>leave by itself</button>
            {nav.push ? (
                <>
                    <button onClick={() => void nav.push!(pickerView, {name: "picker"}, target)}>
                        open picker
                    </button>
                    <button onClick={() => void nav.push!(formView, {name: "connect"}, PROJECT)}>
                        open child form
                    </button>
                </>
            ) : (
                <span>no push</span>
            )}
        </div>
    )
}
const formView: ViewDef<{name: string}> = defineView({
    id: "test.form",
    apply: "on_save",
    Component: FormBody,
})

const PickerBody = ({params, nav, target}: ViewProps<{name: string}>) => {
    useViewTitle(params.name)
    return (
        <div>
            {`picker ${params.name}`}
            <button onClick={() => void nav.replace(formView, {name: "chosen"}, target)}>
                choose
            </button>
        </div>
    )
}
const pickerView: ViewDef<{name: string}> = defineView({
    id: "test.picker",
    apply: "immediate",
    Component: PickerBody,
})

/** A form that stays open after its Save lands, as the automation view does. */
const StayingFormBody = ({params}: ViewProps<{name: string}>) => {
    const [value, setValue] = useState("")
    useViewTitle(params.name)
    useViewForm({
        dirty: value !== "",
        blocked: null,
        closeOnSave: false,
        save: async () => {
            const ok = await saveImpl()
            if (ok === true) setValue("")
            return ok
        },
    })
    return (
        <label>
            {`field ${params.name}`}
            <input value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
    )
}
const stayingFormView: ViewDef<{name: string}> = defineView({
    id: "test.stayingForm",
    apply: "on_save",
    Component: StayingFormBody,
})

let stackRef: ViewStack | null = null
const Root = () => {
    const stack = useViewStack()
    stackRef = stack
    return (
        <div>
            <span>root body</span>
            <button onClick={() => void stack.open(formView, {name: "skill"}, AGENT)}>
                open skill
            </button>
        </div>
    )
}

const renderHost = (onEscapeAtRoot?: () => void) =>
    renderInPane(
        <ViewStackHost rootTitle="Agent" onEscapeAtRoot={onEscapeAtRoot}>
            <Root />
        </ViewStackHost>,
    )

const type = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(`field ${name}`), {target: {value}})
const saveRuns = () =>
    waitFor(() =>
        expect(screen.getByRole("button", {name: "Save"}).getAttribute("aria-busy")).toBe("true"),
    )
const dialog = () => screen.queryByTestId("unsaved-changes-dialog")
const answer = (label: string) => fireEvent.click(screen.getByRole("button", {name: label}))

describe("a view that is the root of its tab", () => {
    it("has no header, and Escape stays free; a child names it, and goes back to it", async () => {
        renderInPane(
            <ViewStackHost rootView>
                <Root />
            </ViewStackHost>,
        )
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        expect(screen.queryByRole("navigation", {hidden: true})).toBeNull()
        // True: nothing prevented it, so the pane around it can use it.
        expect(fireEvent.keyDown(openView()!, {key: "Escape"})).toBe(true)
        expect(stackRef?.depth).toBe(1)

        fireEvent.click(screen.getByText("open picker"))
        await here("picker")
        fireEvent.keyDown(openView()!, {key: "Escape"})
        await waitFor(() => expect(stackRef?.depth).toBe(1))
        fireEvent.click(screen.getByText("open picker"))
        await here("picker")
        fireEvent.click(crumb("skill"))
        await waitFor(() => expect(stackRef?.depth).toBe(1))
        expect(screen.queryByRole("navigation", {hidden: true})).toBeNull()
    })
})

describe("ViewStackHost", () => {
    it("opens a view at depth 1 with its target and keeps the root mounted", async () => {
        seen.length = 0
        saveImpl = async () => true
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        expect(openView()).toBeTruthy()
        expect(seen.at(-1)?.target).toEqual(AGENT)
        // The root stays mounted (hidden) so it keeps its scroll position.
        expect(screen.getByText("root body")).toBeTruthy()
        expect(stackRef?.depth).toBe(1)
    })

    it("pushes children with their own target, and the last level cannot push", async () => {
        seen.length = 0
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        fireEvent.click(screen.getByText("open child form"))
        await here("connect")
        expect(seen.at(-1)?.target).toEqual(PROJECT)
        expect(crumb("Agent")).toBeTruthy()
        expect(crumb("skill")).toBeTruthy()
        expect(stackRef?.depth).toBe(2)
        fireEvent.click(within(openView()!).getByText("open child form"))
        await waitFor(() => expect(stackRef?.depth).toBe(3))
        fireEvent.click(within(openView()!).getByText("open child form"))
        await waitFor(() => expect(stackRef?.depth).toBe(4))
        expect(seen.at(-1)?.push).toBeNull()
        expect(screen.getByText("no push")).toBeTruthy()
    })

    it("replaces a picker with its chosen form at the same depth; Save returns to the parent", async () => {
        seen.length = 0
        saveImpl = async () => true
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        fireEvent.click(screen.getByText("open picker"))
        await screen.findByText("picker picker")
        fireEvent.click(screen.getByText("choose"))
        await screen.findByLabelText("field chosen")
        // The crumb title arrives in an effect after the form mounts.
        await here("chosen")
        expect(screen.queryByText("picker picker")).toBeNull()
        expect(stackRef?.depth).toBe(2)
        type("chosen", "x")
        answer("Save")
        await here("skill")
        expect(stackRef?.depth).toBe(1)
    })

    it("a form chosen in a picker over a dirty parent asks about the parent first", async () => {
        saveImpl = async () => true
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(screen.getByText("open picker"))
        await screen.findByText("picker picker")
        fireEvent.click(screen.getByText("choose"))
        await waitFor(() => expect(dialog()).toBeTruthy())
        expect(screen.getByText("leave skill")).toBeTruthy()
        answer("Keep editing")
        await waitFor(() => expect(dialog()).toBeNull())
        expect(screen.getByText("picker picker")).toBeTruthy()
        fireEvent.click(screen.getByText("choose"))
        await waitFor(() => expect(dialog()).toBeTruthy())
        answer("Discard")
        await screen.findByLabelText("field chosen")
        // The parent mounted again from saved data, so only the new form can be dirty.
        expect(stackRef?.dirty).toBe(false)
    })

    it("takes the breadcrumb title from useViewTitle", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await here("skill")
        type("skill", "release-qa")
        await here("release-qa")
    })

    it("Cancel drops the edits without a question", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        answer("Cancel")
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        expect(dialog()).toBeNull()
    })

    it("guarded back: Keep editing keeps the view and resolves false", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        expect(screen.getByText("leave skill")).toBeTruthy()
        answer("Keep editing")
        await waitFor(() => expect(dialog()).toBeNull())
        expect((screen.getByLabelText("field skill") as HTMLInputElement).value).toBe("edited")
    })

    it("guarded back: Discard leaves without saving", async () => {
        const save = vi.fn(async () => true)
        saveImpl = save
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.keyDown(screen.getByLabelText("field skill"), {key: "Escape"})
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Discard")
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        expect(save).not.toHaveBeenCalled()
    })

    it("guarded back: Save changes saves, then leaves; a failed save stays", async () => {
        let ok = false
        saveImpl = async () => ok
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Save changes")
        // The failure is a toast; the dialog asks again, and the view keeps its edits.
        await screen.findByText("Could not save your changes.")
        expect(dialog()).toBeTruthy()
        expect((screen.getByLabelText("field skill") as HTMLInputElement).value).toBe("edited")

        ok = true
        answer("Save changes")
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
    })

    it("a second Back while Save changes runs is dropped", async () => {
        const pending = deferred()
        saveImpl = () => pending.promise
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Save changes")
        fireEvent.click(crumb("Agent"))
        await act(async () => pending.resolve(true))
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        await new Promise((r) => setTimeout(r, 20))
        expect(dialog()).toBeNull()
    })

    it("a failed Save changes of a parent under a picker shows the error", async () => {
        saveImpl = async () => false
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(screen.getByText("open picker"))
        await screen.findByText("picker picker")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Save changes")
        await screen.findByText("Could not save your changes.")
        answer("Keep editing")
        await waitFor(() => expect(dialog()).toBeNull())
        expect(screen.getByText("picker picker")).toBeTruthy()
    })

    it("Save changes before a child form remounts the parent from saved data", async () => {
        saveImpl = async () => true
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(screen.getByText("open child form"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Save changes")
        await screen.findByLabelText("field connect")
        type("connect", "child edit")
        // Only the child is dirty now, so closing asks about the child.
        act(() => {
            void stackRef!.closeAll()
        })
        await screen.findByTestId("unsaved-changes-dialog")
        expect(screen.getByText("leave connect")).toBeTruthy()
    })

    it("the view takes no input while its Save runs, and a held Escape does not close the parent", async () => {
        const pending = deferred()
        saveImpl = () => pending.promise
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        fireEvent.click(screen.getByText("open child form"))
        await screen.findByLabelText("field connect")
        type("connect", "child edit")
        answer("Save")
        await saveRuns()
        expect(openView()?.hasAttribute("inert")).toBe(true)
        fireEvent.keyDown(screen.getByLabelText("field connect"), {key: "Escape"})
        await act(async () => pending.resolve(true))
        // Save closed the child; the held Escape does not also close the parent.
        await here("skill")
        expect(screen.getByLabelText("field skill")).toBeTruthy()
    })

    it("Save changes is disabled while the edits are not valid", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "invalid")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        expect(
            (screen.getByRole("button", {name: "Save changes"}) as HTMLButtonElement).disabled,
        ).toBe(true)
    })

    it("Save is pending: a second click is ignored and navigation waits", async () => {
        const pending = deferred()
        const save = vi.fn(() => pending.promise)
        saveImpl = save
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        answer("Save")
        await saveRuns()
        answer("Save")
        expect(save).toHaveBeenCalledTimes(1)
        expect(stackRef?.dirty).toBe(true)

        let closed: boolean | undefined
        act(() => {
            void stackRef!.closeAll().then((r) => (closed = r))
        })
        await new Promise((r) => setTimeout(r, 20))
        expect(closed).toBeUndefined()
        expect(screen.getByLabelText("field skill")).toBeTruthy()

        await act(async () => pending.resolve(true))
        await waitFor(() => expect(closed).toBe(true))
        expect(screen.queryByLabelText("field skill")).toBeNull()
    })

    it("a failed Save keeps the view with its edits, and Save works again", async () => {
        let ok = false
        saveImpl = async () => ok
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        answer("Save")
        // The failure is a toast that stays, with Retry.
        await screen.findByText("Could not save your changes.")
        expect((screen.getByLabelText("field skill") as HTMLInputElement).value).toBe("edited")
        ok = true
        answer("Retry")
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
    })

    it("a failed Save of the leave question shows the toast, and its Retry leaves", async () => {
        let ok = false
        saveImpl = async () => ok
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Save changes")
        await screen.findByText("Could not save your changes.")
        expect(dialog()).toBeTruthy()
        ok = true
        fireEvent.click(screen.getByRole("button", {name: "Retry", hidden: true}))
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        expect(dialog()).toBeNull()
    })

    it('a step that resolves "stay" keeps the view, shows no failure and takes input again', async () => {
        let result: ViewSaveResult = "stay"
        saveImpl = async () => result
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        answer("Save")
        await waitFor(() =>
            expect(screen.getByRole("button", {name: "Save"}).hasAttribute("disabled")).toBe(false),
        )
        expect(screen.queryByRole("alert")).toBeNull()
        expect((screen.getByLabelText("field skill") as HTMLInputElement).value).toBe("edited")
        // From the unsaved-changes dialog, "stay" keeps the person on the view.
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Save changes")
        await waitFor(() => expect(dialog()).toBeNull())
        expect(screen.getByLabelText("field skill")).toBeTruthy()
        result = true
        answer("Save")
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
    })

    it("a view that leaves by itself while the dialog asks leaves once the question ends", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        // The view's step ends (for example the sign-in window reports back) under the dialog.
        fireEvent.click(screen.getByText("leave by itself"))
        expect(screen.getByLabelText("field skill")).toBeTruthy()
        answer("Keep editing")
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
    })

    it("open is refused when the person keeps editing", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        let opened: boolean | undefined
        act(() => {
            void stackRef!.open(formView, {name: "other"}, AGENT).then((r) => (opened = r))
        })
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Keep editing")
        await waitFor(() => expect(opened).toBe(false))
        expect(screen.getByLabelText("field skill")).toBeTruthy()
    })

    it("a picker opens over a dirty parent; closeAll asks with the parent's description", async () => {
        const save = vi.fn(async () => true)
        saveImpl = save
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(screen.getByText("open picker"))
        await screen.findByText("picker picker")
        expect(dialog()).toBeNull()
        expect(stackRef?.dirty).toBe(true)

        let closed: boolean | undefined
        act(() => {
            void stackRef!.closeAll().then((r) => (closed = r))
        })
        await screen.findByTestId("unsaved-changes-dialog")
        expect(screen.getByText("leave skill")).toBeTruthy()
        answer("Save changes")
        await waitFor(() => expect(closed).toBe(true))
        expect(save).toHaveBeenCalledTimes(1)
    })

    it("a child with its own form asks first; Discard resets the parent and opens the child", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        fireEvent.click(screen.getByText("open child form"))
        await screen.findByTestId("unsaved-changes-dialog")
        answer("Discard")
        await screen.findByLabelText("field connect")
        fireEvent.click(await waitFor(() => crumb("skill")))
        const parent = (await screen.findByLabelText("field skill")) as HTMLInputElement
        expect(parent.value).toBe("")
    })

    it("a Back held behind a child's Save does not also close the parent", async () => {
        const pending = deferred()
        saveImpl = () => pending.promise
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        fireEvent.click(screen.getByText("open child form"))
        await screen.findByLabelText("field connect")
        type("connect", "child edit")
        answer("Save")
        await saveRuns()
        let first: boolean | undefined
        let second: boolean | undefined
        act(() => {
            void stackRef!.back().then((r) => (first = r))
            void stackRef!.back().then((r) => (second = r))
        })
        await act(async () => pending.resolve(true))
        // Save closed the child; the held Back belonged to the child, so the parent stays.
        await here("skill")
        await waitFor(() => expect(first).toBe(false))
        expect(second).toBe(false)
        expect(screen.getByLabelText("field skill")).toBeTruthy()
    })

    it("a view that leaves by itself while its Save runs leaves once the save ends", async () => {
        const pending = deferred()
        saveImpl = () => pending.promise
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        answer("Save")
        await saveRuns()
        // The view's step ends (for example the sign-in window reports back) while Save runs.
        fireEvent.click(screen.getByText("leave by itself"))
        expect(screen.getByLabelText("field skill")).toBeTruthy()
        await act(async () => pending.resolve(false))
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
    })

    it("the Save button is disabled while the edits are not valid", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        expect((screen.getByRole("button", {name: "Save"}) as HTMLButtonElement).disabled).toBe(
            false,
        )
        type("skill", "invalid")
        expect(screen.getByRole("button", {name: "Save"}).getAttribute("aria-disabled")).toBe(
            "true",
        )
    })

    it("leaving a view opened with no change never asks", async () => {
        const save = vi.fn(async () => true)
        saveImpl = save
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        expect(stackRef?.dirty).toBe(false)
        // Escape, the root crumb, back and closeAll all leave at once.
        fireEvent.keyDown(screen.getByLabelText("field skill"), {key: "Escape"})
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        fireEvent.click(crumb("Agent"))
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        let closed: boolean | undefined
        act(() => {
            void stackRef!.closeAll().then((r) => (closed = r))
        })
        await waitFor(() => expect(closed).toBe(true))
        expect(dialog()).toBeNull()
        expect(save).not.toHaveBeenCalled()
    })

    it("an edit undone back to the loaded value does not ask", async () => {
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        expect(stackRef?.dirty).toBe(true)
        type("skill", "")
        expect(stackRef?.dirty).toBe(false)
        fireEvent.click(crumb("Agent"))
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        expect(dialog()).toBeNull()
    })

    it("a Retry that fails at once keeps its toast, and saves the view that failed", async () => {
        const save = vi.fn(async () => false)
        saveImpl = save
        renderHost()
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        type("skill", "edited")
        answer("Save")
        await screen.findByRole("button", {name: "Retry"})
        fireEvent.click(screen.getByText("open picker"))
        await screen.findByText(/^picker /)
        answer("Retry")
        await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
        // Longer than Sonner takes to remove a toast.
        await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
        expect(screen.getByRole("button", {name: "Retry"})).toBeTruthy()
        saveImpl = async () => true
        answer("Retry")
        await waitFor(() => expect(screen.getByText("root body")).toBeTruthy())
        await waitFor(() => expect(stackRef?.depth).toBe(0))
    })

    it("a view that stays open after Save still leaves from Save changes", async () => {
        const save = vi.fn(async () => true)
        saveImpl = save
        renderHost()
        act(() => {
            void stackRef!.open(stayingFormView, {name: "automation"}, PROJECT)
        })
        await screen.findByLabelText("field automation")
        type("automation", "edited")
        answer("Save")
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
        // The Save button keeps the view open, with no failure line.
        expect(screen.getByLabelText("field automation")).toBeTruthy()
        expect(screen.queryByRole("alert")).toBeNull()
        type("automation", "edited again")
        fireEvent.click(crumb("Agent"))
        await screen.findByTestId("unsaved-changes-dialog")
        // Without a line of its own, the dialog names the view.
        expect(
            screen.getByText("If you discard them, your changes to automation are lost."),
        ).toBeTruthy()
        answer("Save changes")
        await waitFor(() => expect(screen.queryByLabelText("field automation")).toBeNull())
        expect(save).toHaveBeenCalledTimes(2)
    })

    it("a view hands a result back to the view that opened it", async () => {
        const chosen = vi.fn()
        const chooseView = defineView<object, string>({
            id: "test.choose",
            apply: "immediate",
            Component: ({nav}) => (
                <button onClick={() => nav.finish("zendesk")}>choose zendesk</button>
            ),
        })
        const askView = defineView<object>({
            id: "test.ask",
            apply: "immediate",
            Component: ({nav, target}) => (
                <button onClick={() => void nav.push?.(chooseView, {}, target, chosen)}>ask</button>
            ),
        })
        renderHost()
        act(() => void stackRef!.open(askView, {}, AGENT))
        fireEvent.click(await screen.findByText("ask"))
        fireEvent.click(await screen.findByText("choose zendesk"))
        await waitFor(() => expect(stackRef?.depth).toBe(1))
        expect(chosen).toHaveBeenCalledWith("zendesk")
    })

    describe("two dirty forms", () => {
        const parentSave = vi.fn()
        const childSave = vi.fn()
        const secretView = defineView<object, string>({
            id: "test.secret",
            apply: "on_save",
            keepsParents: true,
            Component: ({nav}) => {
                const [value, setValue] = useState("")
                useViewTitle("secret")
                useViewForm({
                    dirty: value !== "",
                    blocked: null,
                    leaveDescription: "leave secret",
                    save: async () => {
                        childSave(value)
                        nav.finish(value)
                        return true
                    },
                })
                return (
                    <input
                        aria-label="field secret"
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                    />
                )
            },
        })
        const connectView = defineView<{edited: boolean}>({
            id: "test.connect",
            apply: "on_save",
            Component: ({params, nav, target}) => {
                const [secret, setSecret] = useState<string | null>(null)
                useViewTitle("connection")
                useViewForm({
                    dirty: params.edited || secret !== null,
                    blocked: secret === null ? "Add a secret" : null,
                    leaveDescription: "leave connection",
                    save: async () => {
                        parentSave(secret)
                        return true
                    },
                })
                return (
                    <button onClick={() => void nav.push?.(secretView, {}, target, setSecret)}>
                        new secret
                    </button>
                )
            },
        })
        /** Both forms open, the child dirty, and the pane asked to close. */
        const closeOverTwo = async (edited = true) => {
            parentSave.mockClear()
            childSave.mockClear()
            renderHost()
            act(() => void stackRef!.open(connectView, {edited}, AGENT))
            fireEvent.click(await screen.findByText("new secret"))
            await screen.findByLabelText("field secret")
            type("secret", "key")
            const left = vi.fn()
            act(() => void stackRef!.closeAll().then(left))
            await screen.findByText("leave secret")
            return left
        }

        it("Keep editing on the child changes nothing", async () => {
            const left = await closeOverTwo()
            answer("Keep editing")
            await waitFor(() => expect(left).toHaveBeenCalledWith(false))
            expect(dialog()).toBeNull()
            expect(stackRef?.depth).toBe(2)
        })

        it("Discard on both asks once each, and saves neither", async () => {
            const left = await closeOverTwo()
            answer("Discard")
            // It got no secret, so its Save is off, and the dialog says why.
            await within(await screen.findByRole("alertdialog")).findByText("Add a secret")
            await waitFor(() =>
                expect(document.activeElement).toBe(
                    screen.getByRole("button", {name: "Keep editing"}),
                ),
            )
            answer("Discard")
            await waitFor(() => expect(left).toHaveBeenCalledWith(true))
            expect(stackRef?.depth).toBe(0)
            expect(childSave).not.toHaveBeenCalled()
            expect(parentSave).not.toHaveBeenCalled()
        })

        it("Save on the child gives its result to the parent before the parent is asked", async () => {
            const left = await closeOverTwo()
            answer("Save changes")
            await screen.findByText("leave connection")
            answer("Save changes")
            await waitFor(() => expect(left).toHaveBeenCalledWith(true))
            expect(parentSave).toHaveBeenCalledWith("key")
        })

        it("a clean parent that the child's result made dirty is asked too", async () => {
            await closeOverTwo(false)
            answer("Save changes")
            await screen.findByText("leave connection")
        })

        it("Keep editing on the parent stops there: the child has left", async () => {
            const left = await closeOverTwo()
            answer("Discard")
            await within(await screen.findByRole("alertdialog")).findByText("Add a secret")
            answer("Keep editing")
            await waitFor(() => expect(left).toHaveBeenCalledWith(false))
            await here("connection")
            expect(stackRef?.depth).toBe(1)
        })
    })

    it("the leave question follows the view: a check that ends turns Save on", async () => {
        let endCheck: () => void = () => undefined
        const checkView = defineView<Record<string, never>>({
            id: "test.check",
            apply: "on_save",
            Component: () => {
                const [checking, setChecking] = useState(true)
                endCheck = () => setChecking(false)
                useViewTitle("key")
                useViewForm({
                    dirty: true,
                    blocked: checking ? "Wait for the key check to save." : null,
                    leaveDescription: "leave key",
                    save: async () => true,
                })
                return null
            },
        })
        renderHost()
        act(() => void stackRef!.open(checkView, {}, AGENT))
        await here("key")
        act(() => void stackRef!.closeAll())
        const question = within(await screen.findByRole("alertdialog"))
        const save = () => question.getByRole<HTMLButtonElement>("button", {name: "Save changes"})
        question.getByText("Wait for the key check to save.")
        expect(save().disabled).toBe(true)
        act(() => endCheck())
        await waitFor(() => expect(save().disabled).toBe(false))
        expect(question.queryByText("Wait for the key check to save.")).toBeNull()
        question.getByText("leave key")
    })

    it("Escape at the root calls onEscapeAtRoot; with a clean view it goes back", async () => {
        const onEscape = vi.fn()
        renderHost(onEscape)
        fireEvent.keyDown(screen.getByText("open skill"), {key: "Escape"})
        expect(onEscape).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByText("open skill"))
        await screen.findByLabelText("field skill")
        fireEvent.keyDown(screen.getByLabelText("field skill"), {key: "Escape"})
        await waitFor(() => expect(screen.queryByLabelText("field skill")).toBeNull())
        expect(onEscape).toHaveBeenCalledTimes(1)
    })
})

describe("useOptionalViewStack", () => {
    const Probe = () => {
        const stack = useOptionalViewStack()
        return <span>{stack ? `stack depth ${stack.depth}` : "no stack"}</span>
    }

    it("returns null outside a host, where useViewStack throws", () => {
        render(<Probe />)
        expect(screen.getByText("no stack")).toBeTruthy()
        const Strict = () => {
            useViewStack()
            return null
        }
        vi.spyOn(console, "error").mockImplementation(() => {})
        expect(() => render(<Strict />)).toThrow("useViewStack must be used inside a ViewStackHost")
        vi.restoreAllMocks()
    })

    it("returns the host's stack inside a host", () => {
        render(
            <ViewStackHost>
                <Probe />
            </ViewStackHost>,
        )
        expect(screen.getByText("stack depth 0")).toBeTruthy()
    })
})

describe("useViewOpener", () => {
    const LabelBody = () => {
        useViewTitle("connect")
        useViewForm({
            dirty: true,
            blocked: null,
            save: async () => true,
            leaveDescription: "leave connect",
            saveLabel: "Connect",
        })
        return <span>connect body</span>
    }
    const labelView = defineView({id: "test.label", apply: "on_save", Component: LabelBody})

    const OpenerRoot = () => {
        const views = useViewOpener()
        return (
            <>
                <button onClick={() => void views.open(pickerView, {name: "model"}, AGENT)}>
                    open model
                </button>
                <button onClick={() => void views.open(labelView, {}, PROJECT)}>open label</button>
                {views.dialog}
            </>
        )
    }

    it("opens the view in the nearest stack when there is one", async () => {
        render(
            <ViewStackHost rootTitle="Agent">
                <OpenerRoot />
            </ViewStackHost>,
        )
        await act(async () => fireEvent.click(screen.getByText("open model")))
        expect(crumb("Agent")).toBeTruthy()
        expect(screen.getByText("picker model")).toBeTruthy()
    })

    it("with no stack, opens the view in a dialog that closes with Close", async () => {
        render(<OpenerRoot />)
        await act(async () => fireEvent.click(screen.getByText("open model")))
        expect(await screen.findByText("picker model")).toBeTruthy()
        // An immediate view has no Done; the dialog's Close leaves it.
        expect(screen.queryByRole("button", {name: "Done"})).toBeNull()
        await act(async () => fireEvent.click(screen.getByRole("button", {name: "Close"})))
        await waitFor(() => expect(screen.queryByText("picker model")).toBeNull(), {
            timeout: 2000,
        })
    })

    it("the Save button takes the view's label", async () => {
        render(<OpenerRoot />)
        await act(async () => fireEvent.click(screen.getByText("open label")))
        expect(await screen.findByRole("button", {name: "Connect"})).toBeTruthy()
    })
})
