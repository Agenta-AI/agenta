// @vitest-environment jsdom
//
// The agent's Configuration card draws every shared row for an agent with nothing configured. The
// permissions row was once missing, and the MCP row was drawn only on a Claude harness or with a
// server, so "Connect a server" was absent on exactly the agents with none.
import {act} from "react"

import {
    AGENT_CONFIG_ROW_KEYS,
    AGENT_CONFIG_ROW_TITLES,
    agentLatestRevisionAtomFamily,
} from "@agenta/entity-ui/agent"
import {createStore, type PrimitiveAtom, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {AgentConfigCard} from "@/features/agents/AgentConfigCard"

// Hoisted above the imports by vitest. The revision seam is mocked at the module the package
// barrel re-exports it from.
vi.mock("../../../packages/agenta-entity-ui/src/agent/state", async () => {
    const {atom} = await import("jotai")
    const revision = atom({})
    return {agentLatestRevisionAtomFamily: () => revision}
})
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

/** Nothing configured, on a harness that once hid the MCP row. */
const BARE = {harness: {kind: "pi_core"}}

let host: HTMLDivElement
let root: Root

const mount = async (node: React.ReactNode, agent: Record<string, unknown>) => {
    const store = createStore()
    store.set(agentLatestRevisionAtomFamily("agent") as unknown as PrimitiveAtom<unknown>, {
        data: {data: {parameters: {agent}}},
        isPending: false,
        isError: false,
        refetch: () => undefined,
    })
    await act(async () => root.render(<Provider store={store}>{node}</Provider>))
    return (host.textContent ?? "").replace(/\s+/g, " ").trim()
}

beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

/** The one row whose noun each host declares for itself; this app calls tools Integrations. */
const MOBILE_TITLES = {...AGENT_CONFIG_ROW_TITLES, tools: "Integrations"}

const mobileCard = (agent: Record<string, unknown>) =>
    mount(<AgentConfigCard agentId="agent" onEdit={() => undefined} />, agent)

describe("an agent with nothing configured", () => {
    it("draws the MCP row with no server on the agent", async () => {
        const mobile = await mobileCard(BARE)

        expect(mobile).toContain(AGENT_CONFIG_ROW_TITLES.mcps)
        expect(mobile).toContain("Connect a server")
    })

    it("lists the same rows as a configured agent does", async () => {
        // The row list is what this suite exists for, and it must not depend on how much of the
        // agent is filled in either.
        const mobile = await mobileCard(BARE)

        for (const key of AGENT_CONFIG_ROW_KEYS) {
            expect(mobile).toContain(MOBILE_TITLES[key])
        }
    })
})
