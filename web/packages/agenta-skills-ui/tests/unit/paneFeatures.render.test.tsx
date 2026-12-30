/** Each switch of `PaneFeatures` that a skill view reads: off removes its control. */
import {act, useState, type ReactNode} from "react"

import {PaneShell, useScopeBadge, type PaneFeatures} from "@agenta/ui/pane"
import {defineView, useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)
vi.mock("@agenta/skills/state", async () => ({
    invalidateSkillsListCache: () => undefined,
    skillsResolveDataAtom: (await import("jotai")).atom([]),
}))

import {AgentSkillCreateBody} from "../../src/AgentSkillCreateBody"
import {EMPTY_SKILL_DRAFT} from "../../src/skillDraft"
import {SkillPaneEditor} from "../../src/SkillPaneEditor"
import {useSkillFiles} from "../../src/useSkillFiles"

import {button, press, render, until} from "./domHelpers"

const nothing = () => undefined

const NewSkill = () => (
    <AgentSkillCreateBody
        onAdd={nothing}
        onFinish={nothing}
        onCancel={nothing}
        onCreateWithAi={nothing}
    />
)
const Editor = () => <SkillPaneEditor draft={EMPTY_SKILL_DRAFT} onChange={nothing} hero={null} />
const Remover = () => {
    const [draft, setDraft] = useState({
        ...EMPTY_SKILL_DRAFT,
        files: [{path: "a.md", content: "A"}],
    })
    const {remove} = useSkillFiles(draft, setDraft)
    return <button onClick={() => remove("a.md")}>{`${draft.files.length} files`}</button>
}
const Scope = () => <p>{useScopeBadge()({value: "project"}) ? "scope shown" : "no scope"}</p>

const Opener = ({children}: {children: ReactNode}) => {
    const stack = useViewStack()
    return (
        <button onClick={() => void stack.open(view, {children}, {kind: "project"})}>open</button>
    )
}
const view = defineView<{children: ReactNode}>({
    id: "test.feature",
    apply: "on_save",
    Component: ({params}) => params.children,
})
const open = async (children: ReactNode, features: Partial<PaneFeatures>) => {
    await render(
        <PaneShell layout={{kind: "docked", size: "regular"}} features={features}>
            <ViewStackHost rootTitle="Agent">
                <Opener>{children}</Opener>
            </ViewStackHost>
        </PaneShell>,
    )
    await press("open")
}
const text = () => document.body.textContent ?? ""

it.each([true, false])("createWithAi %s", async (createWithAi) => {
    await open(<NewSkill />, {createWithAi})
    await until(() => text().includes("GitHub"))
    expect(text().includes("Create with AI")).toBe(createWithAi)
})

it.each([true, false])("fileTree %s", async (fileTree) => {
    await open(<Editor />, {fileTree})
    await until(() => document.querySelector("textarea"))
    expect(Boolean(button("Files"))).toBe(fileTree)
})

it.each([true, false])("undoRemove %s", async (undoRemove) => {
    await open(<Remover />, {undoRemove})
    await press("1 files")
    await until(() => button("0 files"))
    // The toast takes a moment to draw.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(Boolean(button("Undo"))).toBe(undoRemove)
})

it.each([true, false])("scopeChip %s", async (scopeChip) => {
    await open(<Scope />, {scopeChip})
    await until(() => text().includes(scopeChip ? "scope shown" : "no scope"))
})
