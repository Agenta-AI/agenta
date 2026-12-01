// @vitest-environment jsdom
/**
 * A template create, end to end in the browser state: the load runs create-only, the builder's
 * first message waits as the pending task of a new builder chat, the chat is linked to the new
 * agent for the Builder panel, and the builder page opens with the pane on the agent.
 */
import {act, createElement} from "react"

import {projectIdAtom, userAtom} from "@agenta/shared/state"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {push, createAgent, template} = vi.hoisted(() => ({
    push: vi.fn(),
    createAgent: vi.fn(),
    template: {key: "pr-reviewer", name: "PR reviewer"},
}))
vi.mock("next/router", () => ({useRouter: () => ({push})}))
vi.mock("@agenta/chat/state", () => ({markSessionFresh: vi.fn()}))
vi.mock("@agenta/home-ui", () => ({useCreateAgent: () => createAgent}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        BUILDER_AGENT_SLUG: "__ag__builder",
        // The loaded catalogue; lookups resolve against the list the hook read from it.
        agentTemplatesAtom: atom([template]),
        agentTemplateByKey: (templates: {key: string}[], key: string) =>
            templates.find((item) => item.key === key),
        invalidateWorkflowsListCache: vi.fn(),
    }
})
vi.mock("@/lib/ids", () => ({newId: () => "chat-1"}))

import {useNewAgentAction} from "@/features/agents/useNewAgentAction"
import {readBuilderChats} from "@/features/builder/builderChatLink"
import {pendingTasksAtom} from "@/features/home/pendingTask"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true
let root: Root
let actions: ReturnType<typeof useNewAgentAction>
let store: ReturnType<typeof createStore>
const base = "/w/workspace/p/project"

beforeEach(async () => {
    window.localStorage.clear()
    push.mockReset().mockResolvedValue(true)
    createAgent.mockReset().mockResolvedValue({
        appId: "agent-1",
        revisionId: "rev-1",
        name: "PR reviewer",
        firstMessage: {
            content: "Build a PR reviewer.\n\nSetup.",
            displayContent: "Build a PR reviewer.",
        },
    })
    store = createStore()
    store.set(userAtom, {id: "user-1"} as never)
    store.set(projectIdAtom, "project")
    root = createRoot(document.createElement("div"))
    const Probe = () => {
        actions = useNewAgentAction(base)
        return null
    }
    await act(async () => root.render(createElement(Provider, {store}, createElement(Probe))))
})
afterEach(() => act(() => root.unmount()))

describe("template create", () => {
    it("opens the builder on the new agent with the template's message waiting", async () => {
        await act(async () => actions.createFromTemplate("pr-reviewer"))
        expect(createAgent).toHaveBeenCalledWith(
            expect.objectContaining({template, name: "PR reviewer", createOnly: true}),
        )
        expect(push).toHaveBeenCalledWith(`${base}/builder/chat-1?tab=agent%3Aagent-1`)
        const task = store.get(pendingTasksAtom)["chat-1"]
        expect(task).toMatchObject({agentId: "__ag__builder", text: "Build a PR reviewer."})
        expect(task.executionText).toMatch(/Build a PR reviewer\.\n\nSetup\.$/)
        // The Builder panel on the agent finds this chat.
        expect(readBuilderChats("user-1", "project", "agent-1")).toEqual(["chat-1"])
    })

    it("drops the waiting message when the navigation does not happen", async () => {
        push.mockResolvedValue(false)
        let handedOff = true
        await act(async () => {
            handedOff = await actions.createFromPrompt({text: "", templateKey: "pr-reviewer"})
        })
        expect(handedOff).toBe(false)
        expect(store.get(pendingTasksAtom)).toEqual({})
        expect(actions.error).toBeTruthy()
    })

    it("opens a typed request with no tab and no chat link", async () => {
        await act(async () => {
            await actions.createFromPrompt({text: "Help me write", sessionId: "staged"})
        })
        expect(createAgent).not.toHaveBeenCalled()
        expect(push).toHaveBeenCalledWith(`${base}/builder/staged`)
        expect(store.get(pendingTasksAtom).staged).toMatchObject({text: "Help me write"})
        expect(store.get(pendingTasksAtom).staged.executionText).toBeUndefined()
        expect(window.localStorage.length).toBe(0)
    })
})
