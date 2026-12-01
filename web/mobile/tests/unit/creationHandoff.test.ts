/**
 * Every creation entry opens the builder (design D12): a blank create opens a new builder chat, a
 * typed request becomes the builder's first message with no agent created, and a template loads
 * create-only, then opens the builder on the new agent with the setup message the load composed.
 */
import {beforeEach, describe, expect, it, vi} from "vitest"

const mocks = vi.hoisted(() => ({
    create: vi.fn(),
    push: vi.fn(),
    open: vi.fn(),
    captureIntent: vi.fn(),
}))
vi.mock("react", () => ({
    useCallback: (fn: unknown) => fn,
    useState: (value: unknown) => [value, vi.fn()],
}))
vi.mock("next/router", () => ({useRouter: () => ({push: mocks.push})}))
vi.mock("@agenta/entities/workflow", () => ({
    agentTemplatesAtom: "templates",
    agentTemplateByKey: (templates: {key: string}[], key: string) =>
        templates.find((template) => template.key === key),
    invalidateWorkflowsListCache: vi.fn(),
}))
vi.mock("@agenta/home-ui", () => ({useCreateAgent: () => mocks.create}))
vi.mock("@agenta/chat/assets", () => ({uploadAttachment: vi.fn()}))
vi.mock("@agenta/shared/state", () => ({projectIdAtom: "project"}))
vi.mock("@/features/analytics/client", () => ({captureIntent: mocks.captureIntent}))
// The real jotai stays under the mock: @agenta/i18n builds its language atoms from it.
vi.mock("jotai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("jotai")>()
    return {
        ...actual,
        useAtomValue: (atom: unknown) =>
            typeof atom !== "string"
                ? actual.useAtomValue(atom as Parameters<typeof actual.useAtomValue>[0])
                : atom === "templates"
                  ? [{key: "reviewer", name: "Reviewer"}]
                  : "project-1",
    }
})
vi.mock("../../src/lib/ids", () => ({newId: () => "fresh-chat"}))
vi.mock("../../src/features/builder/openBuilderWithMessage", () => ({
    useOpenBuilderWithMessage: () => mocks.open,
}))

import {useNewAgentAction} from "../../src/features/agents/useNewAgentAction"
import {CONTEXT_LINE_PREFIX} from "../../src/features/builder/pageContext"

const FIRST_MESSAGE = {
    content: "Build a reviewer.\n\nAgenta created Reviewer from this template.",
    displayContent: "Build a reviewer.",
}

beforeEach(() => {
    vi.clearAllMocks()
    mocks.push.mockResolvedValue(true)
    mocks.open.mockResolvedValue(true)
    mocks.create.mockResolvedValue({
        appId: "agent-1",
        revisionId: "rev-1",
        name: "Reviewer",
        firstMessage: FIRST_MESSAGE,
    })
})

describe("blank create", () => {
    it("opens a new builder chat for a new agent and creates nothing", () => {
        useNewAgentAction("/base").create()
        expect(mocks.captureIntent).toHaveBeenCalledWith({source: "skipped"})
        expect(mocks.push).toHaveBeenCalledWith("/base/builder?new=agent")
        expect(mocks.create).not.toHaveBeenCalled()
    })
})

describe("typed request", () => {
    it("sends the text as the builder's first message in the staging chat, with no agent", async () => {
        const handedOff = vi.fn()
        const parts = [{type: "file", mediaType: "text/plain", url: "u", filename: "a.txt"}]
        const ok = await useNewAgentAction("/base").createFromPrompt({
            text: "Summarize my unread email every morning",
            sessionId: "staging",
            parts: parts as never,
            onHandedOff: handedOff,
        })
        expect(ok).toBe(true)
        expect(mocks.create).not.toHaveBeenCalled()
        expect(mocks.open).toHaveBeenCalledWith({
            chatId: "staging",
            text: "Summarize my unread email every morning",
            parts,
        })
        expect(handedOff).toHaveBeenCalledOnce()
    })

    it("mints a builder chat id when the caller has none", async () => {
        await useNewAgentAction("/base").createFromPrompt({text: "Hello"})
        expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({chatId: "fresh-chat"}))
    })

    it("opens a new builder chat when nothing was typed", async () => {
        await useNewAgentAction("/base").createFromPrompt({text: "  "})
        expect(mocks.open).not.toHaveBeenCalled()
        expect(mocks.push).toHaveBeenCalledWith("/base/builder?new=agent")
    })

    it("reports a hand-off whose navigation did not happen", async () => {
        mocks.open.mockResolvedValue(false)
        expect(await useNewAgentAction("/base").createFromPrompt({text: "Hello"})).toBe(false)
    })
})

describe("template create", () => {
    it("loads create-only, then opens the builder on the agent with the composed message", async () => {
        const created = vi.fn()
        const handedOff = vi.fn()
        const ok = await useNewAgentAction("/base").createFromPrompt({
            text: "Build a reviewer.",
            name: "Reviewer",
            templateKey: "reviewer",
            sessionId: "staging",
            onCreated: created,
            onHandedOff: handedOff,
        })
        expect(ok).toBe(true)
        expect(mocks.create).toHaveBeenCalledWith(
            expect.objectContaining({
                createOnly: true,
                template: {key: "reviewer", name: "Reviewer"},
                initialMessage: "Build a reviewer.",
            }),
        )
        // A create-only load carries no files: they go with the builder message.
        expect(mocks.create.mock.calls[0][0]).not.toHaveProperty("attachmentIds")
        expect(created).toHaveBeenCalledWith(expect.objectContaining({appId: "agent-1"}))
        expect(handedOff).toHaveBeenCalledOnce()
        const [message] = mocks.open.mock.calls[0]
        expect(message).toMatchObject({
            chatId: "staging",
            text: "Build a reviewer.",
            agent: {id: "agent-1", name: "Reviewer"},
        })
        expect(message.executionText).toBe(
            `${CONTEXT_LINE_PREFIX} ${JSON.stringify({
                subject: {kind: "agent", id: "agent-1", name: "Reviewer"},
                agent: {id: "agent-1", name: "Reviewer"},
                has_unsaved_draft: false,
            })}\n\n${FIRST_MESSAGE.content}`,
        )
    })

    it("records the template choice before the load", () => {
        useNewAgentAction("/base").createFromTemplate("reviewer")
        expect(mocks.captureIntent).toHaveBeenCalledWith({
            source: "template",
            properties: {template: "Reviewer", templateId: "reviewer", templateCategory: undefined},
            intentValue: "Reviewer",
        })
    })

    it("stays on the page when the load fails", async () => {
        mocks.create.mockResolvedValue(null)
        const handedOff = vi.fn()
        const ok = await useNewAgentAction("/base").createFromPrompt({
            text: "",
            templateKey: "reviewer",
            onHandedOff: handedOff,
        })
        expect(ok).toBe(false)
        expect(mocks.open).not.toHaveBeenCalled()
        expect(mocks.push).not.toHaveBeenCalled()
        expect(handedOff).not.toHaveBeenCalled()
    })

    it("never falls back to a typed request for a key the catalogue cannot resolve", async () => {
        const ok = await useNewAgentAction("/base").createFromPrompt({
            text: "Review",
            templateKey: "missing",
        })
        expect(ok).toBe(false)
        expect(mocks.create).not.toHaveBeenCalled()
        expect(mocks.open).not.toHaveBeenCalled()
    })
})
