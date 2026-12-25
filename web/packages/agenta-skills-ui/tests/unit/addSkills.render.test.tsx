/** Add skills: typing never loses the search field, and the last row of a group hands its focus on. */
import {act, useState} from "react"

import {PaneShell} from "@agenta/ui/pane"
import {defineView, useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {atom} from "jotai"
import {expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)
vi.mock("@agenta/skills/state", () => {
    const skills = ["alpha", "beta", "gamma"].map((name) => ({
        workflow_id: name,
        workflow_slug: name,
        skill_name: name,
    }))
    return {
        skillsResolveDataAtom: atom(skills),
        skillsResolveQueryAtom: atom({isPending: false, isError: false}),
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
const open = async () => {
    await render(
        <PaneShell layout={{kind: "docked", size: "regular"}}>
            <ViewStackHost rootTitle="Agent">
                <Opener />
            </ViewStackHost>
        </PaneShell>,
    )
    await press("open")
    await until(() => button("Add beta"))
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
