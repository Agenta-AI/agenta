/**
 * The skill view of an agent: a skill is found by its address in the list as it is now; the body
 * for its kind gets it and writes it back in place; a skill that left the agent shows the removed
 * state. The bodies have their own tests in @agenta/skills-ui.
 */
import {act, createElement} from "react"

import {DrillInUIProvider, type SkillsBridge} from "@agenta/editor/drill-in"
import {ViewStackHost, useViewStack} from "@agenta/ui/view-stack"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    skillIndexOf,
    skillItemRef,
    skillView,
} from "../../src/DrillInView/SchemaControls/agentTemplate/views/skillView"

import {byText, click, currentCrumb, findByText} from "./domHelpers"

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

const TRIAGE = {name: "ticket-triage", description: "Triage tickets", body: "# Steps"}
const EMBED = {
    name: "ticket-triage",
    "@ag.embed": {"@ag.references": {workflow: {slug: "ticket-triage-4k2p"}}},
}

const Opener = ({skillKey}: {skillKey: string}) => {
    const stack = useViewStack()
    return (
        <button
            onClick={() =>
                void stack.open(
                    skillView,
                    {item: {list: "skills", key: skillKey}},
                    {kind: "agent_draft", revisionId: "rev-1"},
                )
            }
        >
            open
        </button>
    )
}

let root: Root
let host: HTMLDivElement

const tree = (skillKey: string, bridge: Partial<SkillsBridge>) => (
    <DrillInUIProvider components={{skills: bridge as SkillsBridge}}>
        <ViewStackHost rootTitle="Agent">
            <Opener skillKey={skillKey} />
        </ViewStackHost>
    </DrillInUIProvider>
)

const openSkill = async (skillKey: string, bridge: Partial<SkillsBridge>) => {
    await act(async () => root.render(tree(skillKey, bridge)))
    await click(byText("open"))
}

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {skills: [{name: "plain-writing", description: "d", body: "b"}, TRIAGE]}
    writer.readOnly = false
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
    })
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

const RegistrySkillBody: SkillsBridge["RegistrySkillBody"] = ({params, readOnly}) =>
    createElement("span", null, `registry:${params.slug}:${Boolean(readOnly)}`)

describe("skill addresses", () => {
    it("is the name, the embed slug, or the place of a skill that has none or shares it", () => {
        const skills = [TRIAGE, EMBED, {description: "no name"}, TRIAGE]
        const keys = skills.map((_, index) => skillItemRef(skills, index).key)
        expect(keys).toEqual(["#0", "ticket-triage-4k2p", "#2", "#3"])
        expect(keys.map((key) => skillIndexOf(skills, key))).toEqual([0, 1, 2, 3])
        expect(skillIndexOf(skills, "#9")).toBe(-1)
    })

    it("finds the published skill by its name after Publish swapped it for a reference", () => {
        expect(skillIndexOf([EMBED], "ticket-triage")).toBe(0)
        expect(skillIndexOf([TRIAGE], "other")).toBe(-1)
    })
})

describe("skill view", () => {
    // A save once stored `skills: []` over entries the panel did not write.
    it("Save leaves every entry the panel did not write byte-identical", async () => {
        const others = [
            EMBED,
            {"@ag.embed": {"@ag.references": {file: "/tmp/agenta/gstack-autoplan/SKILL.md"}}},
            {
                "@ag.embed": {
                    "@ag.references": {workflow: {slug: "__ag__getting_started_with_agenta"}},
                    "@ag.selector": {path: "parameters.skill"},
                },
            },
        ]
        const stored = JSON.stringify(others)
        const mine = {name: "labels", description: "d", body: "b"}
        writer.agent = {skills: [...others, mine]}
        const AgentOnlySkillBody: SkillsBridge["AgentOnlySkillBody"] = ({onReplace}) =>
            createElement("button", {onClick: () => onReplace({...mine, body: "c"})}, "save")
        await openSkill("labels", {AgentOnlySkillBody})
        await click(await findByText("save"))
        const next = writer.agent.skills as unknown[]
        expect(JSON.stringify(next.slice(0, 3))).toBe(stored)
        expect(next[3]).toEqual({...mine, body: "c"})
    })

    it("writes an agent-only skill back in place and leaves the others", async () => {
        const next = {...TRIAGE, description: "Triage every new ticket"}
        const AgentOnlySkillBody: SkillsBridge["AgentOnlySkillBody"] = ({entry, onReplace}) =>
            createElement("button", {onClick: () => onReplace(next)}, `edit:${String(entry.name)}`)
        await openSkill("ticket-triage", {AgentOnlySkillBody})
        await click(await findByText("edit:ticket-triage"))
        expect(writer.agent.skills).toEqual([
            {name: "plain-writing", description: "d", body: "b"},
            next,
        ])
    })

    // Builder saves reorder the list while a view is open; Save must not land on another skill.
    describe.each([
        ["no name", {description: "Mine", body: "x"}, {description: "Neighbour", body: "y"}],
        ["a shared name", {name: "twin", body: "x"}, {name: "twin", body: "y"}],
    ])("a skill with %s, open while a neighbour leaves", (_label, mine, neighbour) => {
        const first = {name: "plain-writing", description: "d", body: "b"}
        let save: (next: Record<string, unknown>) => boolean
        const AgentOnlySkillBody: SkillsBridge["AgentOnlySkillBody"] = ({entry, onReplace}) => {
            save = onReplace
            return createElement("span", null, `body:${String(entry.body)}`)
        }
        const bridge = {AgentOnlySkillBody}
        const builderSaves = async (skills: unknown[]) => {
            writer.agent = {skills}
            await act(async () => root.render(tree("#1", bridge)))
        }

        it("is followed to its new place", async () => {
            writer.agent = {skills: [first, mine, neighbour]}
            await openSkill("#1", bridge)
            await findByText("body:x")
            await builderSaves([mine, neighbour])
            await findByText("body:x")
            await act(async () => void save({...mine, body: "saved"}))
            expect(writer.agent.skills).toEqual([{...mine, body: "saved"}, neighbour])
        })

        it("once removed, writes nothing and shows the removed state", async () => {
            writer.agent = {skills: [first, mine, neighbour]}
            await openSkill("#1", bridge)
            await findByText("body:x")
            const left = [first, neighbour]
            // The write can come before the view has drawn the new list.
            writer.agent = {skills: left}
            await act(async () => expect(save({...mine, body: "saved"})).toBe(false))
            expect(writer.agent.skills).toBe(left)
            await builderSaves(left)
            await findByText("This skill is no longer in the agent.")
        })
    })

    it("a reference with no slug shows the removed state", async () => {
        writer.agent = {skills: [{"@ag.embed": {"@ag.references": {workflow: {}}}}]}
        await openSkill("#0", {RegistrySkillBody})
        await findByText("This skill is no longer in the agent.")
    })

    it("shows the registry body once the skill is a reference, still at its old address", async () => {
        const AgentOnlySkillBody: SkillsBridge["AgentOnlySkillBody"] = ({onReplace}) =>
            createElement("button", {onClick: () => onReplace(EMBED)}, "publish")
        await openSkill("ticket-triage", {AgentOnlySkillBody, RegistrySkillBody})
        await click(await findByText("publish"))
        await openSkill("ticket-triage", {AgentOnlySkillBody, RegistrySkillBody})
        await findByText("registry:ticket-triage-4k2p:false")
    })

    it("a person who cannot edit the agent gets the registry skill read only", async () => {
        writer.agent = {skills: [EMBED]}
        writer.readOnly = true
        await openSkill("ticket-triage-4k2p", {RegistrySkillBody})
        await findByText("registry:ticket-triage-4k2p:true")
    })

    it("a skill that left the agent shows the removed state, never another skill", async () => {
        writer.agent = {skills: [{name: "plain-writing", description: "d", body: "b"}]}
        await openSkill("ticket-triage", {})
        await findByText("This skill is no longer in the agent.")
        expect(currentCrumb("ticket-triage")).toBeTruthy()
        expect(byText("plain-writing")).toBeUndefined()
    })
})
