/** Add skills: typing never loses the search field, and the last row of a group hands its focus on. */
import {act, useState} from "react"

import {PaneShell, type PaneLayout} from "@agenta/ui/pane"
import {defineView, useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {atom, Provider} from "jotai"
import {expect, it, vi} from "vitest"

const {load} = vi.hoisted(() => ({load: {failed: false, refetch: vi.fn()}}))
vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)
vi.mock("@agenta/skills/state", () => {
    const skills = ["alpha", "beta", "gamma"].map((name) => ({
        workflow_id: name,
        workflow_slug: name,
        skill_name: name,
    }))
    return {
        skillsResolveDataAtom: atom(() => (load.failed ? [] : skills)),
        skillsResolveQueryAtom: atom(() => ({
            isPending: false,
            isError: load.failed,
            isFetching: false,
            refetch: load.refetch,
        })),
    }
})

import {AddSkillsBody} from "../../src/AddSkillsBody"

import {button, press, render, type, until} from "./domHelpers"

const FIELD = 'input[aria-label="Search skills"]'

const Added = () => {
    const [slugs, setSlugs] = useState(["alpha"])
    return (
        <AddSkillsBody
            addedSlugs={slugs}
            onAdd={(entry) => setSlugs((all) => [...all, String(entry.name)])}
            onRemove={(slug) => setSlugs((all) => all.filter((each) => each !== slug))}
            onNewSkill={() => undefined}
        />
    )
}
const view = defineView({id: "test.add", apply: "immediate", Component: Added})
const Opener = () => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, {}, {kind: "project"})}>open</button>
}
const open = async (shown = "Add beta", layout: PaneLayout = {kind: "docked", size: "regular"}) => {
    await render(
        // A new store: the registry is read again.
        <Provider>
            <PaneShell layout={layout}>
                <ViewStackHost rootTitle="Agent">
                    <Opener />
                </ViewStackHost>
            </PaneShell>
        </Provider>,
    )
    await press("open")
    await until(() => button(shown))
}

it("keeps the search field while the search hides the added skills, and all skills", async () => {
    await open()
    const field = document.querySelector<HTMLInputElement>(FIELD)
    await act(async () => field?.focus())
    for (const search of ["bet", "zzz", ""]) {
        await type(FIELD, search)
        expect(document.activeElement, search).toBe(field)
    }
})

it("moves the focus to the other group when the last row of a group leaves", async () => {
    await open()
    await act(async () => button("Remove alpha")?.focus())
    await press("Remove alpha")
    expect(button("Add alpha")).toBeDefined()
    expect(document.activeElement?.closest("[data-group-row]")?.textContent).toContain("beta")
})

it("a registry that did not load is one line with Retry, and Retry reads it again", async () => {
    load.failed = true
    await open("Retry")
    const error = [...document.querySelectorAll('[role="alert"]')].map((each) => each.textContent)
    expect(error.join()).toContain("Could not load skills.")
    expect(button("New")).toBeDefined()
    await press("Retry")
    expect(load.refetch).toHaveBeenCalledOnce()
    load.failed = false
})

it("on a phone an added skill leaves from its menu", async () => {
    await open("Add beta", {kind: "phone"})
    expect(document.body.textContent).toContain("On this agent")
    expect(button("Remove alpha")).toBeUndefined()
    await press("More actions for alpha")
    await press("Remove from agent")
    await until(() => button("Add alpha"))
})
