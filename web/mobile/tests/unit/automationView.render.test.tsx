// @vitest-environment jsdom
/**
 * The automation view: it saves through the pane's footer and stays, an event without its required
 * filters is not sent, and the row menu's "Run history" puts the history over it once.
 */
import {createElement} from "react"

import {render as mount, act, cleanup, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const editor = vi.hoisted(() => ({
    dirty: false,
    waiting: false,
    filtersMissing: false,
    save: vi.fn(),
    load: null as unknown,
}))
const toast = vi.hoisted(() => ({show: vi.fn(), dismiss: vi.fn()}))
vi.mock("@agenta/ui/pane", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    usePaneToast: () => toast,
}))
const viewForm = vi.hoisted(() => ({
    last: null as null | {
        dirty: boolean
        blocked: string | null
        actionRow?: false
        save: () => Promise<unknown>
    },
}))

vi.mock("@agenta/automation-ui", async (importOriginal) => {
    const row = {id: "sch-1", name: "Daily summary", kind: "schedule", agentId: "agent-1", raw: {}}
    const load = {
        kind: "ready",
        value: {automation: row, preview: row, agent: {kind: "named", name: "Support triage"}},
    }
    return {
        ...(await importOriginal<object>()),
        AutomationDetailBody: () => null,
        AutomationDeleteDialog: () => null,
        useRunPersonNotice: () => false,
        useAutomationRowActions: () => ({refresh: vi.fn(), revoke: vi.fn()}),
        useAutomationEditor: () => ({
            ...editor,
            load: editor.load ?? load,
            draft: {agentId: "agent-1"},
        }),
    }
})
vi.mock("@agenta/ui/view-stack", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useViewForm: (form: typeof viewForm.last) => {
        viewForm.last = form
    },
    useViewTitle: () => undefined,
    useViewHeader: () => undefined,
}))
vi.mock("../../src/features/automations/useAutomationRunNow", () => ({
    useAutomationRunNow: () => ({run: vi.fn(), starting: false}),
}))

import {automationRunHistoryView} from "../../src/features/automations/automationView"
import AutomationViewBody from "../../src/features/automations/AutomationViewBody"

beforeEach(() => {
    Object.assign(editor, {dirty: false, waiting: false, filtersMissing: false, load: null})
    editor.save.mockReset().mockResolvedValue(true)
    viewForm.last = null
    toast.show.mockReset()
})
afterEach(cleanup)

const params = {
    automationId: "sch-1",
    workspaceId: "w",
    projectId: "p",
    place: "pane" as const,
}
const target = {kind: "project" as const}
const element = (push: () => unknown, extra: Record<string, unknown> = {}) =>
    createElement(AutomationViewBody, {
        params: {...params, ...extra},
        target,
        nav: {depth: 1, push, replace: vi.fn(), back: vi.fn(), cancel: vi.fn(), finish: vi.fn()},
    } as never)
const save = async () => {
    let outcome: unknown
    await act(async () => {
        outcome = await viewForm.last?.save()
    })
    return outcome
}

describe("saving", () => {
    it("sends the draft and says so; a failed save says nothing here", async () => {
        editor.dirty = true
        mount(element(vi.fn()))
        expect(viewForm.last).toMatchObject({dirty: true, blocked: null})
        expect(await save()).toBe(true)
        expect(editor.save).toHaveBeenCalledTimes(1)
        expect(toast.show).toHaveBeenCalledWith({kind: "success", text: "Changes saved."})
        toast.show.mockReset()
        editor.save.mockResolvedValue(false)
        expect(await save()).toBe(false)
        expect(toast.show).not.toHaveBeenCalled()
    })

    it("waits for the agent, and says so", () => {
        editor.waiting = true
        mount(element(vi.fn()))
        expect(viewForm.last?.blocked).toBeTruthy()
    })

    it("sends nothing while a new event lacks its filters", async () => {
        editor.dirty = true
        editor.filtersMissing = true
        mount(element(vi.fn()))
        expect(await save()).toBe("stay")
        expect(editor.save).not.toHaveBeenCalled()
    })
})

describe("the footer", () => {
    it("is there from the skeleton on, and gone when there is no automation", () => {
        editor.load = {kind: "loading"}
        const {rerender} = mount(element(vi.fn()))
        expect(viewForm.last?.actionRow).toBeUndefined()
        editor.load = {kind: "ready", value: null}
        rerender(element(vi.fn()))
        expect(viewForm.last?.actionRow).toBe(false)
    })
})

describe("a deleted automation", () => {
    it("has one mark in every place, and a way back where there is a list", () => {
        editor.load = {kind: "ready", value: null}
        const {container, rerender} = mount(element(vi.fn()))
        const mark = () => container.querySelector("[data-slot=empty-icon] svg")?.innerHTML
        const inPane = mark()
        const back = screen.getByRole("button", {name: "Back to automations"})
        expect(back.querySelector("svg")).toBeTruthy()
        rerender(element(vi.fn(), {place: "tab"}))
        expect(mark()).toBe(inPane)
        expect(screen.queryByRole("button")).toBeNull()
    })
})

describe("openRuns", () => {
    it("puts the run history over the automation once", () => {
        const push = vi.fn()
        const {rerender} = mount(element(push, {openRuns: true}))
        rerender(element(push, {openRuns: true}))
        expect(push).toHaveBeenCalledTimes(1)
        expect(push).toHaveBeenCalledWith(
            automationRunHistoryView,
            expect.objectContaining({automationId: "sch-1"}),
            target,
        )
    })
})
