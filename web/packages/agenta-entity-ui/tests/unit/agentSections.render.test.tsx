/** The sections of the Agent tab: labelled groups in a pane, rows that open screens on a phone. */
import {act, type ReactNode} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {AgentTemplateSectionList} from "../../src/DrillInView/SchemaControls/agentTemplate/AgentTemplateSectionList"
import {
    PhoneSectionsContext,
    type PhoneSectionsApi,
} from "../../src/DrillInView/SchemaControls/agentTemplate/phoneSections"
import {integrationsSection} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/IntegrationsSection"
import type {AgentTemplateSectionDescriptor} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/types"
import {
    SectionMarksContext,
    useSectionMarks,
} from "../../src/DrillInView/SchemaControls/sectionMarks"

import {byText, click, keyDown} from "./domHelpers"

let root: Root
let host: HTMLDivElement
beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    vi.clearAllMocks()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const openModel = vi.fn()
const addSkill = vi.fn()
const sections: AgentTemplateSectionDescriptor[] = [
    {
        key: "model-harness",
        icon: null,
        title: "Model",
        phoneSummary: "Claude Sonnet 5.5",
        onOpen: openModel,
        content: <button onClick={openModel}>Claude Sonnet 5.5</button>,
    },
    {
        key: "skills",
        icon: null,
        title: "Skills",
        phoneSummary: "ticket-triage, plain-writing",
        add: {kind: "action", label: "Add skill", onSelect: addSkill},
        content: <p>skill rows</p>,
    },
    {key: "mcp", icon: null, title: "MCP servers", content: null},
]

const renderList = (phone: PhoneSectionsApi | null, wrap = (node: ReactNode) => node) =>
    act(async () =>
        root.render(
            <PhoneSectionsContext.Provider value={phone}>
                {wrap(<AgentTemplateSectionList sections={sections} />)}
            </PhoneSectionsContext.Provider>,
        ),
    )

const addButton = () =>
    [...document.querySelectorAll("button")].find(
        (node) => (node.getAttribute("aria-label") ?? node.textContent) === "Add skill",
    )
const phoneList = () => document.querySelector('[data-testid="phone-section-list"]')

describe("in a pane", () => {
    it("adds from the section's label", async () => {
        await renderList(null)
        await click(addButton())
        expect(addSkill).toHaveBeenCalledOnce()
    })
})

describe("on a phone", () => {
    it("lists the sections with their current value, and opens a view or a screen", async () => {
        const show = vi.fn()
        await renderList({shownKey: null, show})
        expect(byText("ticket-triage, plain-writing")).toBeTruthy()
        expect(byText("skill rows")).toBeUndefined()
        await click(byText("Model"))
        expect(openModel).toHaveBeenCalledOnce()
        expect(show).not.toHaveBeenCalled()
        await click(byText("Skills"))
        expect(show).toHaveBeenCalledWith("skills", "Skills")
    })

    it("does not open a section with nothing to show", async () => {
        const show = vi.fn()
        await renderList({shownKey: null, show})
        await click(byText("MCP servers"))
        expect(show).not.toHaveBeenCalled()
    })

    it("shows the open section alone, with its add as the main button", async () => {
        await renderList({shownKey: "skills", show: vi.fn()})
        expect(phoneList()).toBeNull()
        expect(byText("skill rows")).toBeTruthy()
        await click(addButton())
        expect(addSkill).toHaveBeenCalledOnce()
    })
})

describe("an empty Integrations section", () => {
    const section = (disabled: boolean, openAddIntegration: (() => void) | undefined) =>
        integrationsSection({
            t: ((key: string) => key) as never,
            hasTools: true,
            disabled,
            openAddIntegration,
            tools: [],
            otherTools: [],
            integrationRows: [],
            toolStatusFor: () => undefined,
            gatewayToolsEnabled: true,
            openIntegrationRow: vi.fn(),
            openToolItem: vi.fn(),
            askRemoveIntegration: vi.fn(),
        })

    it("stays for a viewer, with no way to add", () => {
        const shown = section(true, vi.fn())
        expect(shown && shown.key).toBe("tools")
        expect(shown && shown.add).toBeUndefined()
    })

    it("does not show where the host has no integrations", () => {
        expect(section(false, undefined)).toBe(false)
    })
})

describe("section marks", () => {
    const Marked = ({children}: {children: ReactNode}) => {
        const {badgeOf, handlers} = useSectionMarks()
        return (
            <div {...handlers}>
                <span>{badgeOf("skills")?.kind === "status" ? "skills marked" : "no mark"}</span>
                {children}
            </div>
        )
    }

    it("reports a marked section when the person uses it, and no other", async () => {
        const onOpened = vi.fn()
        await renderList(null, (node) => (
            <SectionMarksContext.Provider
                value={{keys: new Set(["skills"]), label: "Changed", onOpened}}
            >
                <Marked>{node}</Marked>
            </SectionMarksContext.Provider>
        ))
        expect(byText("skills marked")).toBeTruthy()
        await click(byText("Claude Sonnet 5.5"))
        expect(onOpened).not.toHaveBeenCalled()
        await keyDown(addButton()!, "Enter")
        expect(onOpened).toHaveBeenCalledWith("skills")
    })
})
