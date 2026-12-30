// @vitest-environment jsdom
/**
 * A new automation of an open agent. The pane holds the agent's REVISION id, and the create reads
 * the agent's latest revision by the agent's own id (#7980), so the view hands on the id from the
 * references. An event picked in the catalog reaches the form.
 */
import {createElement} from "react"

import {render} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {describe, expect, it, vi} from "vitest"

const create = vi.hoisted(() => ({options: null as Record<string, unknown> | null}))
vi.mock("@agenta/automation-ui", () => ({
    AutomationCreateBody: () => null,
    triggerCatalogView: {},
    useAutomationCreate: (options: Record<string, unknown>) => {
        create.options = options
        return {dirty: false, agentLoading: false, create: vi.fn(), setEvent: vi.fn()}
    },
}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    const name = atom("Support agent")
    return {workflowMolecule: {selectors: {artifactName: () => name}}}
})
vi.mock("@agenta/ui/view-stack", () => ({
    useViewForm: () => undefined,
    useViewTitle: () => undefined,
}))

import AutomationNewViewBody from "@/features/automations/AutomationNewViewBody"

const open = (params: Record<string, unknown>) =>
    render(
        createElement(
            Provider,
            {store: createStore()},
            createElement(AutomationNewViewBody, {
                params,
                target: {kind: "project"},
                nav: {},
            } as never),
        ),
    )

describe("a new automation", () => {
    it("binds the agent of the open revision by the agent's own id", () => {
        const references = {
            application: {id: "agent-1", slug: "support-agent"},
            application_variant: {id: "variant-1"},
        }
        const event = {connectionId: "conn-1", eventKey: "STAR_ADDED", triggerConfig: {repo: "a"}}
        open({kind: "event", event, agent: {kind: "bound", revisionId: "revision-1", references}})
        expect(create.options).toMatchObject({
            defaultKind: "event",
            defaultEvent: event,
            defaultAgentId: "agent-1",
            defaultReferences: references,
        })
    })

    it("lets the person pick when the revision's agent is not known", () => {
        open({kind: "schedule", agent: {kind: "bound", revisionId: "revision-1", references: {}}})
        expect(create.options).toMatchObject({defaultAgentId: null, defaultReferences: undefined})
    })
})
