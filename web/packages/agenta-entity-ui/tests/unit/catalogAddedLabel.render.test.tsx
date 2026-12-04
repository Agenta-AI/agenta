/**
 * The "Added" label on the integrations catalog, and the token it is painted with.
 *
 * It read `text-[var(--ag-colorSuccessText)]`, and `--ag-colorSuccessText` is declared in no
 * stylesheet in either app. A custom property that nothing declares produces an invalid
 * declaration rather than a wrong colour, so the label inherited the row's text colour and
 * nothing looked broken enough to notice: the MCP row's own success state rendered green
 * beside one that did not. This is the `--ag-colorLink` bug WP6 found on the tool row, and the
 * class form is the fix because a class that resolves to nothing at least emits no rule anyone
 * can mistake for one.
 *
 * It covered the subagent and skill pickers too, until main replaced both rows with a
 * whole-row toggle that tints the row instead of labelling it. Those two cases went with the
 * label they pinned; this is the one catalog that still has one.
 */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {connections} = vi.hoisted(() => ({
    connections: [
        {
            slug: "github-main",
            integration_key: "github",
            provider_key: "composio",
            status: "ACTIVE",
            // A working connection: only those show "Added" (a pending one shows its tag).
            flags: {is_active: true, is_valid: true},
        },
    ],
}))

// The catalog drawer reads the project's connections and the catalog through hooks over the
// network. Neither is this file's subject: what is asserted is the class on one label.
vi.mock("@agenta/entities/gatewayTool", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTool")>()),
    useToolCatalogIntegrations: () => ({
        integrations: [],
        total: 0,
        hasNextPage: false,
        isFetchingNextPage: false,
        isLoading: false,
        requestMore: () => undefined,
        setCategory: () => undefined,
    }),
    useToolConnectionsQuery: () => ({connections}),
    useToolCatalogCategories: () => ({categories: [], isLoading: false}),
    useToolIntegrationDetail: () => ({integration: {name: "GitHub", categories: []}}),
}))

import {IntegrationCatalog} from "../../src/DrillInView/SchemaControls/agentTemplate/IntegrationCatalog"

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const mount = async (element: ReturnType<typeof createElement>) => {
    await act(async () => {
        root.render(element)
    })
}

/** The drawers are portalled, so the query is against the document, not the host node. */
const addedLabel = () =>
    [...document.querySelectorAll("span")].find(
        // The innermost one: each row wraps it in a span that reads the same.
        (node) => (node.textContent ?? "").trim() === "Added" && !node.querySelector("span"),
    )

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vi.unstubAllGlobals()
})

describe("the Added label on the catalog drawers", () => {
    it("moves a working connection to the On this agent group, with no Added label", async () => {
        await mount(
            createElement(IntegrationCatalog, {
                onConnect: vi.fn(),
                adding: {
                    integrationRows: [
                        {
                            provider: "composio",
                            integration: "github",
                            entry: null,
                            entryIndices: [0],
                            legacyIndices: [],
                            legacyConnections: [],
                        },
                    ],
                    onAddIntegration: vi.fn(),
                    onAddAccount: vi.fn(),
                    onAddPersonalIntegration: vi.fn(),
                },
            }),
        )

        // The group heading says it is added, so the row repeats no label.
        expect(document.body.textContent).toContain("On this agent")
        expect(addedLabel()).toBeUndefined()
        expect(document.body.innerHTML).not.toContain("--ag-colorSuccessText")
    })

    it("is not drawn on a pending connection, which shows its Pending tag instead", async () => {
        const working = connections[0]!.flags
        connections[0]!.flags = {is_active: true, is_valid: false}
        try {
            await mount(
                createElement(IntegrationCatalog, {
                    onConnect: vi.fn(),
                    adding: {
                        integrationRows: [
                            {
                                provider: "composio",
                                integration: "github",
                                entry: null,
                                entryIndices: [0],
                                legacyIndices: [],
                                legacyConnections: [],
                            },
                        ],
                        onAddIntegration: vi.fn(),
                        onAddAccount: vi.fn(),
                        onAddPersonalIntegration: vi.fn(),
                    },
                }),
            )
            expect(addedLabel()).toBeUndefined()
            expect(document.body.textContent).toContain("Pending")
        } finally {
            connections[0]!.flags = working
        }
    })
})
