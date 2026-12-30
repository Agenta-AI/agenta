/**
 * "Add skills" and "New skill" in the agent: each row click adds or removes a skill in the agent
 * configuration at once; "New skill" opens at depth 2 and a created skill is added to the
 * agent. A row of the Skills section removes its skill at once, with Undo.
 */
import {act, createElement} from "react"

import {DrillInUIProvider, type SkillsBridge} from "@agenta/editor/drill-in"
import {ListGroup} from "@agenta/ui/composed"
import {PaneShell} from "@agenta/ui/pane"
import {ViewStackHost, useViewStack} from "@agenta/ui/view-stack"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    BUILDER_CONFIG_SCOPE,
    isReadOnlySkill,
    type AgentConfigScope,
} from "../../src/DrillInView/SchemaControls/agentTemplate/agentConfigScope"
import {skillsSection} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/SkillsSection"
import {
    restoreSkill,
    takeSkill,
    useSkillRemoval,
} from "../../src/DrillInView/SchemaControls/agentTemplate/useSkillRemoval"
import {skillAddView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/skillAddView"

import {byText, click, crumb, currentCrumb, findByText} from "./domHelpers"

// jsdom has none; a tooltip on the focused button uses it.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const {writer} = vi.hoisted(() => ({
    writer: {
        agent: {} as Record<string, unknown>,
        schema: null,
        revisionId: "rev-1",
        readOnly: false,
        update: null as unknown as (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ) => void,
    },
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigWriter: () => writer,
    }),
)

const embed = (slug: string, name: string) => ({
    name,
    "@ag.embed": {"@ag.references": {workflow: {slug}}},
})
const TRIAGE = embed("ticket-triage-8f2a", "ticket-triage")
const INLINE = {name: "ticket-labels", description: "Labels", body: "# Steps"}

const Opener = () => {
    const stack = useViewStack()
    return (
        <button
            onClick={() =>
                void stack.open(skillAddView, {}, {kind: "agent_draft", revisionId: "rev-1"})
            }
        >
            open
        </button>
    )
}

const bridge: Partial<SkillsBridge> = {
    enabled: true,
    AddSkillsBody: ({addedSlugs, onAdd, onRemove, onNewSkill}) =>
        createElement(
            "div",
            null,
            createElement("span", null, `added:${addedSlugs.join(",")}`),
            createElement(
                "button",
                {onClick: () => onAdd(embed("refund-check-7c1d", "refund-check"))},
                "add refund-check",
            ),
            createElement(
                "button",
                {onClick: () => onRemove("ticket-triage-8f2a")},
                "remove ticket-triage",
            ),
            createElement("button", {onClick: onNewSkill}, "new"),
        ),
    NewSkillBody: ({onAdd, onFinish, onCancel}) => {
        const make = () => onAdd([embed("weekly-digest-5e3f", "weekly-digest")])
        return createElement(
            "div",
            null,
            createElement(
                "button",
                {
                    onClick: () => {
                        make()
                        onFinish()
                    },
                },
                "create weekly-digest",
            ),
            createElement("button", {onClick: make}, "one of two"),
            createElement("button", {onClick: onCancel}, "leave"),
        )
    },
}

let root: Root
let host: HTMLDivElement

const render = async (node: React.ReactNode) => {
    await act(async () => root.render(node))
}

const slugs = () =>
    ((writer.agent.skills as Record<string, unknown>[]) ?? []).map((s) => s.name).join(",")

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {skills: [TRIAGE, INLINE]}
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
    })
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Add skills", () => {
    const open = async () => {
        await render(
            <DrillInUIProvider components={{skills: bridge as SkillsBridge}}>
                <ViewStackHost rootTitle="Agent">
                    <Opener />
                </ViewStackHost>
            </DrillInUIProvider>,
        )
        await click(byText("open"))
        await findByText("add refund-check")
    }

    it("each click adds or removes at once, with no Done", async () => {
        await open()
        expect(byText("added:ticket-triage-8f2a")).toBeTruthy()
        expect(currentCrumb("Add skills")).toBeTruthy()
        expect(byText("Done", "button")).toBeUndefined()
        await click(byText("add refund-check"))
        expect(slugs()).toBe("ticket-triage,ticket-labels,refund-check")
        await click(byText("remove ticket-triage"))
        expect(slugs()).toBe("ticket-labels,refund-check")
        // The agent-only skill is never touched by the registry list.
        expect((writer.agent.skills as unknown[])[0]).toBe(INLINE)
    })

    it("opening the list with no clicks changes nothing", async () => {
        await open()
        expect(writer.update).not.toHaveBeenCalled()
        expect(slugs()).toBe("ticket-triage,ticket-labels")
    })

    it("does not add the same registry skill twice", async () => {
        writer.agent = {skills: [embed("refund-check-7c1d", "refund-check")]}
        await open()
        await click(byText("add refund-check"))
        expect(slugs()).toBe("refund-check")
    })

    it("New skill opens at depth 2, and a created skill is added at once", async () => {
        await open()
        await click(byText("new"))
        await findByText("create weekly-digest")
        // Depth 2: Agent › Add skills › New skill.
        expect(crumb("Agent")).toBeTruthy()
        expect(crumb("Add skills")).toBeTruthy()
        await click(byText("create weekly-digest"))
        expect(slugs()).toBe("ticket-triage,ticket-labels,weekly-digest")
        // The made skill closes New skill and goes back to Add skills.
        await findByText("add refund-check")
    })

    it("a skill made before the others failed stays on the agent when the person leaves", async () => {
        await open()
        await click(byText("new"))
        await click(await findByText("one of two"))
        await click(byText("leave"))
        await findByText("add refund-check")
        expect(slugs()).toBe("ticket-triage,ticket-labels,weekly-digest")
    })
})

describe("Skills section remove", () => {
    const Section = ({scope}: {scope: AgentConfigScope | null}) => {
        const removeSkill = useSkillRemoval("rev-1")
        const result = skillsSection({
            t: ((key: string) => key) as never,
            hasSkills: true,
            fieldTitle: (_f, fallback) => fallback,
            skills: writer.agent.skills as unknown[],
            removeSkill,
            handleAddSkill: () => undefined,
            openSkillItem: () => undefined,
            readOnlySkill: (skill) => isReadOnlySkill(skill, scope),
            ownedSkill: (skill) => Boolean(scope?.isOwnedSkill(skill)),
        })
        if (!result) throw new Error("no section")
        return (
            <ListGroup aria-label="Skills" foldKey={result.foldKey}>
                {result.content}
            </ListGroup>
        )
    }
    const section = (scope: AgentConfigScope | null = null) => (
        <PaneShell layout={{kind: "docked", size: "regular"}}>
            <Section scope={scope} />
        </PaneShell>
    )

    it("removes at once, and Undo puts the whole entry back at its place", async () => {
        await render(section())
        await click(document.querySelector('button[aria-label="Remove ticket-triage"]'))
        expect(writer.agent.skills).toEqual([INLINE])
        await click(await findByText("Undo"))
        expect(writer.agent.skills).toEqual([TRIAGE, INLINE])
    })

    it("a skill that the agent's code owns has a lock and no remove", async () => {
        writer.agent = {
            skills: [
                embed("__ag__build-an-agent", "build-an-agent"),
                {name: "builder-notes"},
                INLINE,
            ],
        }
        await render(section(BUILDER_CONFIG_SCOPE))
        const locks = [...document.querySelectorAll("[data-group-row]")].map((row) =>
            Boolean(row.querySelector('[aria-label="You cannot edit this skill."]')),
        )
        expect(locks).toEqual([true, true, false])
        const removes = document.querySelectorAll('[aria-label^="Remove "]')
        expect([...removes].map((each) => each.getAttribute("aria-label"))).toEqual([
            "Remove ticket-labels",
        ])
    })

    it("gives the focus to the next row when the row that has it leaves", async () => {
        await render(section())
        const trash = document.querySelector<HTMLElement>('[aria-label="Remove ticket-triage"]')
        await act(async () => trash?.focus())
        await click(trash)
        await render(section())
        expect(document.activeElement?.closest("[data-group-row]")?.textContent).toContain(
            "ticket-labels",
        )
    })

    it("Undo adds nothing when the same registry skill is on the agent again", () => {
        const taken = takeSkill([TRIAGE, INLINE], {index: 0, entry: TRIAGE})
        expect(taken?.skills).toEqual([INLINE])
        const again = [INLINE, embed("ticket-triage-8f2a", "ticket-triage")]
        expect(taken && restoreSkill(again, taken.removed)).toBe(again)
    })

    it("a row that moved since it was drawn removes its own skill, not the one at its place", () => {
        expect(takeSkill([INLINE, TRIAGE], {index: 0, entry: TRIAGE})?.skills).toEqual([INLINE])
        expect(takeSkill([INLINE], {index: 0, entry: TRIAGE})).toBeNull()
    })
})
