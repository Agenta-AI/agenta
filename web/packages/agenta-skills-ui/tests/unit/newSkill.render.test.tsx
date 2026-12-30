/** New skill: leaving a written one offers to create it, and a small pane finds from its footer. */
import {act} from "react"

import type {NewSkillBodyProps} from "@agenta/editor/drill-in"
import {PaneShell, type PaneLayout} from "@agenta/ui/pane"
import {defineView, useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {beforeEach, expect, it, vi} from "vitest"

const {createSkill, scan} = vi.hoisted(() => ({createSkill: vi.fn(), scan: vi.fn()}))
vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)
vi.mock("@agenta/skills", async (original) => ({
    ...(await original<object>()),
    createSkillWorkflow: createSkill,
    scanSkillSource: scan,
}))
vi.mock("@agenta/skills/state", async () => ({
    invalidateSkillsListCache: () => undefined,
    skillsResolveDataAtom: (await import("jotai")).atom([]),
}))

import {AgentSkillCreateBody} from "../../src/AgentSkillCreateBody"

import {button, press, render, type, until} from "./domHelpers"

const props: NewSkillBodyProps = {
    onAdd: vi.fn(),
    onFinish: vi.fn(),
    onCancel: vi.fn(),
    onCreateWithAi: vi.fn(),
}
const view = defineView({
    id: "test.new",
    apply: "on_save",
    Component: () => <AgentSkillCreateBody {...props} />,
})
const Opener = () => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, {}, {kind: "project"})}>open</button>
}
const open = async (layout: PaneLayout) => {
    await render(
        <PaneShell layout={layout}>
            <ViewStackHost rootTitle="Agent">
                <Opener />
            </ViewStackHost>
        </PaneShell>,
    )
    await press("open")
}
const text = () => document.body.textContent ?? ""

beforeEach(() => vi.clearAllMocks())

const NAME = 'input[aria-label="Name"]'
/** The button of the question, not the one of the footer. */
const answer = (name: string) =>
    until(() =>
        [
            ...document.querySelectorAll<HTMLElement>(
                '[data-testid="unsaved-changes-dialog"] button',
            ),
        ].find((each) => each.textContent === name),
    )

it("Cancel on a written skill asks first; Discard leaves without a skill", async () => {
    await open({kind: "docked", size: "regular"})
    await press("Write a skill")
    await type(NAME, "weekly-report")
    await press("Cancel")
    const discard = await answer("Discard")
    expect(props.onCancel).not.toHaveBeenCalled()
    await act(async () => discard.click())
    expect(props.onCancel).toHaveBeenCalledOnce()
    expect(createSkill).not.toHaveBeenCalled()
})

it("the question creates the skill, adds it and leaves", async () => {
    createSkill.mockResolvedValue({slug: "weekly-report-1"})
    await open({kind: "docked", size: "regular"})
    await press("Write a skill")
    await type(NAME, "weekly-report")
    await type('textarea[placeholder="When the agent should use this skill"]', "Weekly")
    await type('textarea[aria-label="Instructions"]', "Collect the tickets.")
    await press("Cancel")
    const create = await answer("Create and add")
    await act(async () => create.click())
    await until(() => vi.mocked(props.onFinish).mock.calls.length || undefined)
    expect(createSkill).toHaveBeenCalledOnce()
    expect(JSON.stringify(vi.mocked(props.onAdd).mock.calls[0][0])).toContain("weekly-report-1")
})

it("a phone finds skills from the footer", async () => {
    scan.mockResolvedValue({
        scan: {candidates: [{path_in_repo: "a", valid: true, skill: {name: "csv-export"}}]},
    })
    await open({kind: "phone"})
    await press("Import from GitHub")
    await until(() => text().includes("We find every skill in its folders.") || undefined)
    expect(button("Find skills")?.closest("form")).toBeNull()
    await type("input[placeholder]", "https://github.com/acme/support-skills")
    await press("Find skills")
    await until(() => text().includes("csv-export") || undefined)
    expect(button("Find skills")?.closest("form")).not.toBeNull()
    expect(button("Import skills")).toBeDefined()
})
