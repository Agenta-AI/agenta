/** While the name of an integration or a subagent loads, its row is a skeleton, never the raw key. */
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
        const tools = [
            buildGatewayConnectionEntry({
                provider: "composio",
                integration: "zendesk",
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
                    toolStatusFor: () => undefined,
                    gatewayToolsEnabled: true,
                    openIntegrationRow: vi.fn(),
                    openToolItem: vi.fn(),
                    askRemoveIntegration: vi.fn(),
                }),
            )
        detail.isLoading = true
        detail.integration = null
        expect(await textOf(section().content)).not.toMatch(/zendesk/i)
        expect(host.querySelector("[role=status]")).toBeTruthy()
        expect(await textOf(section().phoneSummary)).toBe("")

        detail.isLoading = false
        detail.integration = {name: "Zendesk Suite"}
        expect(await textOf(section().content)).toContain("Zendesk Suite")
        expect(await textOf(section().phoneSummary)).toBe("Zendesk Suite")
    })

    it("a subagent", async () => {
        const catalog = {bySlug: {}, failedSlugs: [], loading: true, retry: vi.fn()}
        const bridge = {
            enabled: true,
            useWorkflowReferenceCatalog: () => catalog,
        } as unknown as WorkflowReferenceBridge
        const section = () =>
            shown(
                subagentsSection({
                    hasTools: true,
                    openAddSubagents: undefined,
                    workflowReference: bridge,
                    subagentTools: [{item: {type: "reference", slug: "lead-finder"}, index: 0}],
                    openSubagent: vi.fn(),
                    toolStatusFor: undefined,
                }),
            )
        expect(await textOf(section().content)).not.toMatch(/lead/i)
        expect(host.querySelector("[role=status]")).toBeTruthy()
        expect(await textOf(section().phoneSummary)).toBe("")

        catalog.loading = false
        expect(await textOf(section().content)).toMatch(/lead/i)
        expect(await textOf(section().phoneSummary)).toMatch(/lead/i)
    })
})
