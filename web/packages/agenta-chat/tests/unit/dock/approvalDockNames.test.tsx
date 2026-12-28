/**
 * The approval dock names agents by their name. A `start_session` call names the agent by the slug
 * or id the model passed; the dock never shows either.
 */
import {cleanup, screen} from "@testing-library/react"
import {atom} from "jotai"
import {afterEach, describe, expect, it, vi} from "vitest"

import type {PendingApproval} from "../../../src/model/approvals"

const AGENT_ID = "01a1c0de-5a7e-4c3b-9f1e-2b8d6e4f0a11"
const SLUG = "new-agent-mwq8s56nt3"

// One atom per key, as an atom family gives: a new atom on every render would loop.
const family = <T,>(read: (key: string) => T) => {
    const atoms = new Map<string, ReturnType<typeof atom<T>>>()
    return (key: string) => {
        if (!atoms.has(key)) atoms.set(key, atom(read(key)))
        return atoms.get(key)!
    }
}

vi.mock("@agenta/entities/workflow", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/workflow")>()),
    retrievedWorkflowRevisionQueryAtomFamily: family((key) => {
        const refs = key ? JSON.parse(key) : {}
        const known = refs.workflow?.slug === SLUG || refs.workflow?.id === AGENT_ID
        return {
            data: known ? {id: "rev-4", workflowId: AGENT_ID, parameters: null} : null,
            isSuccess: !!key,
            isError: false,
        }
    }),
    workflowArtifactQueryAtomFamily: family((workflowId) => ({
        data: workflowId === AGENT_ID ? {id: AGENT_ID, name: "Email writer", slug: SLUG} : null,
        isError: false,
    })),
}))
vi.mock("../../../src/hooks/useAlwaysAllowTool", () => ({
    useAlwaysAllowTool: () => ({
        infoFor: () => ({eligible: false, alreadyAllowed: false}),
        grantMany: () => [],
    }),
}))

// After the mocks: the dock's modules read the mocked agent lookups.
const {ApprovalDock} = await import("../../../src/dock/approval")
const {dockEntry, renderDocks} = await import("./renderDock")

const start = (agent: string, text = "Write a welcome email to Dana"): PendingApproval => ({
    approvalId: `a-${agent}`,
    toolName: "mcp__agenta-tools__start_session",
    input: {agent, text, name: "Welcome email test"},
})

const render = (approvals: PendingApproval[]) =>
    renderDocks([
        dockEntry("Approval", () => (
            <ApprovalDock
                approvals={approvals}
                respond={async () => undefined}
                respondAll={async () => undefined}
                access={{kind: "can-answer"}}
                composerHasDraft={false}
            />
        )),
    ])

afterEach(cleanup)

describe("the start session step", () => {
    it("names the agent that a slug or an id names", async () => {
        render([start(SLUG)])
        expect(
            await screen.findByText(
                "Start a session of Email writer. The new session runs on its own.",
            ),
        ).toBeTruthy()
        expect(document.body.textContent).not.toContain(SLUG)
        cleanup()
        render([start(AGENT_ID)])
        expect(await screen.findByText(/Start a session of Email writer\./)).toBeTruthy()
        expect(document.body.textContent).not.toContain(AGENT_ID.slice(0, 8))
    })

    it("names each step's own agent in a batch", async () => {
        render([start(SLUG), start("market-research", "Find three competitors")])
        expect(await screen.findByText(/Start a session of Email writer\./)).toBeTruthy()
        expect(screen.getByText(/Start a session of market-research\./)).toBeTruthy()
    })

    it("falls back to the slug, never to an id, for an agent it cannot find", async () => {
        render([start("01a1ffff-5a7e-4c3b-9f1e-2b8d6e4f0a11")])
        expect(await screen.findByText(/Start a session of an agent\./)).toBeTruthy()
    })
})

describe("an agent change", () => {
    it("names the agent that the change's slug names, never the slug", async () => {
        render([
            {
                approvalId: "c1",
                toolName: "edit_agent_config",
                input: {agent: SLUG, operations: [{op: "set", path: "/llm/model", value: "b"}]},
            },
        ])
        expect(await screen.findByRole("heading", {name: "Email writer"})).toBeTruthy()
        expect(document.body.textContent).not.toContain(SLUG)
    })
})
