/** While the name of an integration or a subagent loads, its row shows the saved name and opens. */
import {act, type ReactNode} from "react"

import type {WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const detail = vi.hoisted(() => ({
    integration: null as {name: string} | null,
    isLoading: true,
}))
vi.mock("@agenta/entities/gatewayTool", async (original) => ({
    ...(await original<object>()),
    useToolIntegrationDetail: () => detail,
}))

import {integrationsSection} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/IntegrationsSection"
import {subagentsSection} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/SubagentsSection"
import type {SectionResult} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/types"
import {
    buildGatewayConnectionEntry,
    buildIntegrationRows,
} from "../../src/DrillInView/SchemaControls/toolUtils"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

const textOf = async (node: ReactNode) => {
    await act(async () => root.render(<div>{node}</div>))
    return host.textContent ?? ""
}
const shown = (section: SectionResult) => {
    if (!section) throw new Error("the section is hidden")
    return section
}

describe("rows of the Agent tab while names load", () => {
    it("an integration", async () => {
        const openIntegrationRow = vi.fn()
        const tools = [
            buildGatewayConnectionEntry({
                provider: "composio",
                integration: "google_calendar",
                connection: "z1",
                permissions: {default: "allow", tools: {}},
            }),
        ]
        const section = () =>
            shown(
                integrationsSection({
                    t: (key) => key,
                    hasTools: true,
                    openAddIntegration: undefined,
                    tools,
                    integrationRows: buildIntegrationRows(tools),
                    otherTools: [],
                    toolStatusFor: () => undefined,
                    gatewayToolsEnabled: true,
                    openIntegrationRow,
                    openToolItem: vi.fn(),
                    askRemoveIntegration: vi.fn(),
                }),
            )
        detail.isLoading = true
        detail.integration = null
        expect(await textOf(section().phoneSummary)).toBe("Google calendar")
        expect(await textOf(section().content)).toContain("Google calendar")
        await act(async () => host.querySelector<HTMLElement>("[data-row-press]")?.click())
        expect(openIntegrationRow).toHaveBeenCalledOnce()
        expect(host.querySelectorAll("button")).toHaveLength(2)

        detail.isLoading = false
        detail.integration = {name: "Calendar by Google"}
        expect(await textOf(section().content)).toContain("Calendar by Google")
        expect(await textOf(section().phoneSummary)).toBe("Calendar by Google")
    })

    it("a subagent", async () => {
        const catalog = {bySlug: {}, failedSlugs: [], loading: true, retry: vi.fn()}
        const bridge = {
            enabled: true,
            useWorkflowReferenceCatalog: () => catalog,
        } as unknown as WorkflowReferenceBridge
        const openSubagent = vi.fn()
        const saved = {type: "reference", slug: "lead-finder-9f21", name: "Lead finder"}
        const unnamed = {type: "reference", slug: "email-writer-7c02"}
        const section = () =>
            shown(
                subagentsSection({
                    hasTools: true,
                    openAddSubagents: undefined,
                    workflowReference: bridge,
                    subagentTools: [
                        {item: saved, index: 0},
                        {item: unnamed, index: 1},
                    ],
                    openSubagent,
                    toolStatusFor: undefined,
                }),
            )
        // The saved name stands for the current one; a row with only a slug has a bar.
        expect(await textOf(section().content)).toBe("Lead finder")
        for (const row of host.querySelectorAll<HTMLElement>("[data-row-press]"))
            await act(async () => row.click())
        expect(openSubagent).toHaveBeenCalledTimes(2)
        const bins = [...host.querySelectorAll('button[aria-label^="Remove"]')]
        expect(bins.map((bin) => bin.getAttribute("aria-label"))).toEqual([
            "Remove Lead finder",
            "Remove Subagent",
        ])
        expect(await textOf(section().phoneSummary)).toBe("")

        catalog.loading = false
        expect(await textOf(section().content)).toContain("email-writer-7c02")
        expect(await textOf(section().phoneSummary)).toBe("Lead finder, email-writer-7c02")
    })
})
