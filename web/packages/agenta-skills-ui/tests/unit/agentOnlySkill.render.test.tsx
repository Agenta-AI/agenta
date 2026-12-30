/** An agent-only skill: Save keeps what the editor does not show; Publish swaps it or says why not. */
import {act} from "react"

import type {AgentOnlySkillBodyProps} from "@agenta/editor/drill-in"
import {PaneShell} from "@agenta/ui/pane"
import {defineView, useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {beforeEach, expect, it, vi} from "vitest"

const {createSkill} = vi.hoisted(() => ({createSkill: vi.fn()}))
vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)
vi.mock("@agenta/skills", async (original) => ({
    ...(await original<object>()),
    createSkillWorkflow: createSkill,
}))
vi.mock("@agenta/skills/state", () => ({invalidateSkillsListCache: () => undefined}))
vi.mock("@agenta/shared/state", async (original) => ({
    ...(await original<object>()),
    projectIdAtom: (await import("jotai")).atom("proj-1"),
}))

import {AgentOnlySkillBody} from "../../src/AgentOnlySkillBody"

import {button, press, render, type, until} from "./domHelpers"

const ENTRY = {
    name: "ticket-triage",
    description: "Triage tickets",
    body: "# Steps",
    disable_model_invocation: true,
    added_by_hand: {keep: 1},
}
const DESCRIPTION = 'textarea[placeholder="When the agent should use this skill"]'

const onReplace = vi.fn((_next: Record<string, unknown>) => true)
const onSave = vi.fn(async (_next: Record<string, unknown>) => true)

const view = defineView<Pick<AgentOnlySkillBodyProps, "entry">>({
    id: "test.skill",
    apply: "on_save",
    Component: ({params}) => (
        <AgentOnlySkillBody
            entry={params.entry}
            title="Skill"
            access="edit"
            onReplace={onReplace}
            onSave={onSave}
        />
    ),
})
const Opener = ({entry}: {entry: Record<string, unknown>}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, {entry}, {kind: "project"})}>open</button>
}
const open = async (entry: Record<string, unknown> = ENTRY) => {
    await render(
        <PaneShell layout={{kind: "docked", size: "regular"}}>
            <ViewStackHost rootTitle="Agent">
                <Opener entry={entry} />
            </ViewStackHost>
        </PaneShell>,
    )
    await press("open")
    await until(() => document.querySelector(DESCRIPTION))
}

beforeEach(() => {
    onReplace.mockClear()
    onSave.mockClear()
    createSkill.mockReset()
})

it("Save writes the changed field and keeps every key the editor does not show", async () => {
    await open()
    await type(DESCRIPTION, "Triage every new ticket")
    await press("Save")
    expect(onSave).toHaveBeenCalledExactlyOnceWith({
        ...ENTRY,
        description: "Triage every new ticket",
    })
})

it("Publish puts the registry reference in the skill's place", async () => {
    createSkill.mockResolvedValue({slug: "ticket-triage-4k2p", workflowId: "wf-1"})
    await open()
    await press("More actions")
    await press("Publish to skill registry")
    await until(() => onReplace.mock.calls.length || undefined)
    expect(JSON.stringify(onReplace.mock.calls[0][0])).toContain("ticket-triage-4k2p")
})

it("says where the skill is when it left the agent during the publish", async () => {
    createSkill.mockResolvedValue({slug: "ticket-triage-4k2p"})
    onReplace.mockReturnValueOnce(false)
    await open()
    await press("More actions")
    await press("Publish to skill registry")
    await until(() => document.body.textContent?.includes("The skill is in the registry") || null)
})

it("a refused publish says why in the view, and has no Retry", async () => {
    createSkill.mockRejectedValue({statusCode: 409, body: {detail: "The name is taken."}})
    await open()
    await press("More actions")
    await press("Publish to skill registry")
    await until(() => document.body.textContent?.includes("The name is taken.") || undefined)
    expect(button("Retry")).toBeUndefined()
    expect(onReplace).not.toHaveBeenCalled()
})

it("Retry after a failed publish publishes the skill with the edits made since", async () => {
    createSkill.mockRejectedValueOnce(new Error("network"))
    createSkill.mockResolvedValue({slug: "ticket-triage-4k2p"})
    await open()
    await press("More actions")
    await press("Publish to skill registry")
    await until(() => button("Retry"))
    await type(DESCRIPTION, "Edited")
    await press("Retry")
    await until(() => onReplace.mock.calls.length || undefined)
    expect(createSkill.mock.calls[1][0].skill.description).toBe("Edited")
})

it("a file path that Save refuses turns Publish off too", async () => {
    await open({...ENTRY, files: [{path: "../notes.txt", content: "x"}]})
    await press("More actions")
    const item = await until(() =>
        [...document.querySelectorAll('[role="menuitem"]')].find((each) =>
            each.textContent?.startsWith("Publish"),
        ),
    )
    expect(item.getAttribute("aria-disabled")).toBe("true")
})

it("an upload with only skipped files names them, and Upload is off", async () => {
    await open()
    await press("More actions")
    await press("Upload into skill")
    const input = await until(() => document.querySelector<HTMLInputElement>("input[type=file]"))
    const pick = async (name: string, bytes: Uint8Array<ArrayBuffer>) => {
        const file = Object.assign(new File([bytes], name), {arrayBuffer: async () => bytes.buffer})
        Object.defineProperty(input, "files", {value: [file], configurable: true})
        await act(async () => input.dispatchEvent(new Event("change", {bubbles: true})))
    }
    await pick("logo.png", new Uint8Array([137, 80, 0, 1]))
    const zone = document.querySelector('[data-slot="drop-zone"]')
    await until(() => zone?.textContent?.includes("Skipped 1 file: logo.png (binary)") || undefined)
    expect(zone?.textContent).not.toContain("0 files read")
    expect(button("Upload")?.getAttribute("aria-disabled")).toBe("true")
    await pick("notes.md", new Uint8Array([110, 111]))
    await until(() => zone?.textContent?.includes("1 file read") || undefined)
    expect(button("Upload")?.getAttribute("aria-disabled")).toBe(null)
})

it("an upload keeps the header of the skill, and Files closes it", async () => {
    await open()
    await press("More actions")
    await press("Upload into skill")
    await until(() => button("Browse files"))
    expect(document.querySelector("nav")?.textContent).toContain("ticket-triage")
    await press("Files")
    await until(() => button("Add files"))
    expect(button("Browse files")).toBeUndefined()
    expect(button("Save")).toBeDefined()
})
