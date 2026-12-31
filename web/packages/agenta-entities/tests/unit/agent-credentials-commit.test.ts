import {projectIdAtom} from "@agenta/shared/state"
import {atom, createStore} from "jotai"
import {beforeEach, describe, expect, it, vi} from "vitest"

const api = vi.hoisted(() => ({commit: vi.fn(), retrieve: vi.fn(), adopt: vi.fn()}))
vi.mock("@agenta/sdk/resources", () => ({
    getWorkflowsClient: () => ({commitWorkflowRevision: api.commit}),
}))
vi.mock("../../src/workflow/api", () => ({retrieveWorkflowRevision: api.retrieve}))
vi.mock("../../src/workflow/state/commit", () => ({invokeWorkflowCommitCallbacks: api.adopt}))
vi.mock("../../src/workflow/state/store", async () => {
    const {atom} = await import("jotai")
    const {atomFamily} = await import("jotai-family")
    const draft = atomFamily(() => atom<unknown>(null))
    return {
        workflowEntityAtomFamily: atomFamily(() => atom<unknown>(null)),
        workflowDraftAtomFamily: draft,
        workflowIsDirtyAtomFamily: atomFamily(() => atom(false)),
        updateWorkflowDraftAtom: atom(null, (_get, set, id: string, data: unknown) =>
            set(draft(id), data),
        ),
        primeWorkflowRevisionDetailCacheImperative: vi.fn(),
        primeCommittedRevisionRefLists: vi.fn(),
        invalidateWorkflowRevisionsByVariantCache: vi.fn(),
    }
})
import {
    AGENT_CREDENTIALS_CONFLICT_MESSAGE,
    commitAgentCredentialsAtom,
} from "../../src/workflow/state/agentCredentials"
import {
    workflowEntityAtomFamily,
    workflowIsDirtyAtomFamily,
    workflowDraftAtomFamily,
} from "../../src/workflow/state/store"

const bindings = [
    {secret: {slug: "deploy-key"}, binding: {type: "env" as const, name: "DEPLOY_TOKEN"}},
]
const base = {
    id: "rev-1",
    workflow_id: "workflow-1",
    workflow_variant_id: "variant-1",
    data: {parameters: {agent: {instructions: "Keep this prompt", sandbox: {kind: "daytona"}}}},
}
/** A newer head the panel has not adopted: same variant, one more edit. */
const head = {
    ...base,
    id: "rev-head",
    data: {
        parameters: {
            agent: {instructions: "Edited after the panel loaded", sandbox: {kind: "daytona"}},
        },
    },
}
const conflict = () =>
    Object.assign(new Error("Status code: 409"), {
        statusCode: 409,
        body: {detail: {code: "revision_conflict"}},
    })

let store: ReturnType<typeof createStore>
beforeEach(() => {
    vi.resetAllMocks()
    store = createStore()
    store.set(projectIdAtom, "project-1")
    store.set(workflowEntityAtomFamily("rev-1") as ReturnType<typeof atom<typeof base>>, base)
    api.retrieve.mockResolvedValue(base)
    api.commit.mockImplementation(async ({workflow_revision}) => ({
        workflow_revision: {...base, ...workflow_revision, id: "rev-2"},
    }))
    api.adopt.mockResolvedValue(undefined)
})

describe("secret attachment transaction", () => {
    it("commits reference-only bindings against the head and preserves the agent configuration", async () => {
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).resolves.toEqual({revisionId: "rev-2"})
        const [payload, options] = api.commit.mock.calls[0]
        expect(payload.workflow_revision).toMatchObject({
            base_revision_id: "rev-1",
            workflow_variant_id: "variant-1",
            data: {
                parameters: {
                    agent: {
                        instructions: "Keep this prompt",
                        sandbox: {kind: "daytona", credentials: bindings},
                    },
                },
            },
        })
        expect(options.queryParams.project_id).toBe("project-1")
        expect(api.retrieve).toHaveBeenCalledTimes(1)
        expect(api.retrieve).toHaveBeenCalledWith(
            expect.objectContaining({workflowVariantRef: {id: "variant-1"}}),
        )
        expect(api.adopt).toHaveBeenCalledWith(expect.objectContaining({newRevisionId: "rev-2"}), {
            revisionId: "rev-1",
        })
    })
    it("writes a user secret with account_source and no slug", async () => {
        const mixed = [
            {secret: {slug: "jira-token"}, binding: {type: "env" as const, name: "JIRA_TOKEN"}},
            {
                secret: {account_source: "user" as const, slug: "left-over"},
                binding: {type: "env" as const, name: "GITHUB_TOKEN"},
            },
        ]
        await store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings: mixed})
        const [payload] = api.commit.mock.calls[0]
        expect(payload.workflow_revision.data.parameters.agent.sandbox.credentials).toEqual([
            {secret: {slug: "jira-token"}, binding: {type: "env", name: "JIRA_TOKEN"}},
            {secret: {account_source: "user"}, binding: {type: "env", name: "GITHUB_TOKEN"}},
        ])
    })

    it("keeps the namespace of an organization secret when another attachment changes", async () => {
        const mixed = [
            {
                secret: {slug: "shared-key", namespace: "organization" as const},
                binding: {type: "env" as const, name: "SHARED_KEY"},
            },
            {secret: {slug: "jira-token"}, binding: {type: "env" as const, name: "JIRA_TOKEN"}},
        ]
        await store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings: mixed})
        const [payload] = api.commit.mock.calls[0]
        expect(payload.workflow_revision.data.parameters.agent.sandbox.credentials).toEqual(mixed)
    })

    it("saves the default Agenta tools entry on an agent saved without one", async () => {
        await store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings})
        const [payload] = api.commit.mock.calls[0]
        expect(payload.workflow_revision.data.parameters.agent.tools).toEqual([
            {
                type: "agenta_tools",
                tools: {
                    get_current_session: "allow",
                    rename_session: "allow",
                    suggest_replies: "allow",
                },
            },
        ])
    })

    it("anchors on a newer head when the panel displays an older revision (#6734)", async () => {
        api.retrieve.mockResolvedValue(head)
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).resolves.toEqual({revisionId: "rev-2"})
        const [payload] = api.commit.mock.calls[0]
        expect(payload.workflow_revision).toMatchObject({
            base_revision_id: "rev-head",
            data: {
                parameters: {
                    agent: {
                        instructions: "Edited after the panel loaded",
                        sandbox: {kind: "daytona", credentials: bindings},
                    },
                },
            },
        })
        expect(api.adopt).toHaveBeenCalledWith(expect.objectContaining({newRevisionId: "rev-2"}), {
            revisionId: "rev-1",
        })
    })
    it("falls back to the displayed revision when the head cannot be read", async () => {
        api.retrieve.mockRejectedValue(new Error("offline"))
        await store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings})
        expect(api.commit.mock.calls[0][0].workflow_revision.base_revision_id).toBe("rev-1")
    })
    it("re-reads once and retries when the head moves during the commit", async () => {
        const moved = {...head, id: "rev-moved"}
        api.retrieve.mockResolvedValueOnce(base).mockResolvedValueOnce(moved)
        api.commit
            .mockRejectedValueOnce(conflict())
            .mockImplementationOnce(async ({workflow_revision}) => ({
                workflow_revision: {...moved, ...workflow_revision, id: "rev-3"},
            }))
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).resolves.toEqual({revisionId: "rev-3"})
        expect(api.commit).toHaveBeenCalledTimes(2)
        expect(api.commit.mock.calls[1][0].workflow_revision.base_revision_id).toBe("rev-moved")
    })
    it("gives up with a plain message after a second conflict", async () => {
        api.retrieve.mockResolvedValue(head)
        api.commit.mockRejectedValue(conflict())
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow(AGENT_CREDENTIALS_CONFLICT_MESSAGE)
        expect(api.commit).toHaveBeenCalledTimes(2)
        expect(api.adopt).not.toHaveBeenCalled()
    })
    it("refuses when the head's attachments differ from the displayed ones", async () => {
        const other = {secret: {slug: "other"}, binding: {type: "env" as const, name: "OTHER"}}
        api.retrieve.mockResolvedValue({
            ...head,
            data: {
                parameters: {
                    agent: {
                        ...head.data.parameters.agent,
                        sandbox: {kind: "daytona", credentials: [other]},
                    },
                },
            },
        })
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow(AGENT_CREDENTIALS_CONFLICT_MESSAGE)
        expect(api.commit).not.toHaveBeenCalled()
        expect(api.adopt).not.toHaveBeenCalled()
    })
    it("refuses when the head that moved during the commit carries other attachments", async () => {
        const other = {secret: {slug: "other"}, binding: {type: "env" as const, name: "OTHER"}}
        const moved = {
            ...head,
            id: "rev-moved",
            data: {
                parameters: {
                    agent: {
                        ...head.data.parameters.agent,
                        sandbox: {kind: "daytona", credentials: [other]},
                    },
                },
            },
        }
        api.retrieve.mockResolvedValueOnce(base).mockResolvedValueOnce(moved)
        api.commit.mockRejectedValueOnce(conflict())
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow(AGENT_CREDENTIALS_CONFLICT_MESSAGE)
        expect(api.commit).toHaveBeenCalledTimes(1)
    })
    it("treats a 409 without the conflict code as a plain failure", async () => {
        api.commit.mockRejectedValue(
            Object.assign(new Error("Status code: 409"), {statusCode: 409, body: "<html>"}),
        )
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow("Status code: 409")
        expect(api.commit).toHaveBeenCalledTimes(1)
    })
    it("does not carry an in-flight draft onto a revision built on a newer head", async () => {
        api.retrieve.mockResolvedValue(head)
        api.commit.mockImplementation(async ({workflow_revision}) => {
            store.set(workflowDraftAtomFamily("rev-1"), {
                data: {parameters: {agent: {instructions: "Typed while saving"}}},
            } as never)
            return {workflow_revision: {...head, ...workflow_revision, id: "rev-2"}}
        })
        await store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings})
        expect(store.get(workflowDraftAtomFamily("rev-2"))).toBeNull()
    })
    it("does not commit or consume unrelated unsaved edits", async () => {
        store.set(workflowIsDirtyAtomFamily("rev-1") as ReturnType<typeof atom<boolean>>, true)
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow("Save or discard")
        expect(api.commit).not.toHaveBeenCalled()
    })
    it("recovers a lost success response without creating another revision", async () => {
        api.commit.mockRejectedValue(new Error("Network disconnected"))
        api.retrieve.mockResolvedValueOnce(base).mockResolvedValueOnce({
            ...base,
            id: "rev-2",
            data: {
                parameters: {
                    agent: {
                        ...base.data.parameters.agent,
                        sandbox: {kind: "daytona", credentials: bindings},
                        tools: [
                            {
                                type: "agenta_tools",
                                tools: {
                                    get_current_session: "allow",
                                    rename_session: "allow",
                                    suggest_replies: "allow",
                                },
                            },
                        ],
                    },
                },
            },
        })
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).resolves.toEqual({revisionId: "rev-2"})
        expect(api.commit).toHaveBeenCalledTimes(1)
    })
    it("does not adopt or overwrite a concurrent configuration change on a plain failure", async () => {
        api.commit.mockRejectedValue(new Error("Network disconnected"))
        api.retrieve.mockResolvedValueOnce(base).mockResolvedValueOnce({...base, id: "rev-other"})
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow("Network disconnected")
        expect(api.adopt).not.toHaveBeenCalled()
    })
    it("does not mistake a changed schema for the lost attachment response", async () => {
        api.commit.mockRejectedValue(new Error("Network disconnected"))
        api.retrieve.mockResolvedValueOnce(base).mockResolvedValueOnce({
            ...base,
            id: "rev-other",
            data: {
                schemas: {inputs: {type: "object"}},
                parameters: {
                    agent: {
                        ...base.data.parameters.agent,
                        sandbox: {kind: "daytona", credentials: bindings},
                    },
                },
            },
        })
        await expect(
            store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings}),
        ).rejects.toThrow("Network disconnected")
        expect(api.adopt).not.toHaveBeenCalled()
    })

    it("preserves edits made during the request on the adopted revision", async () => {
        api.commit.mockImplementation(async ({workflow_revision}) => {
            store.set(workflowDraftAtomFamily("rev-1"), {
                data: {parameters: {agent: {instructions: "Typed while saving"}}},
            } as never)
            return {workflow_revision: {...base, ...workflow_revision, id: "rev-2"}}
        })
        await store.set(commitAgentCredentialsAtom, {revisionId: "rev-1", bindings})
        expect(store.get(workflowDraftAtomFamily("rev-2"))).toMatchObject({
            data: {
                parameters: {
                    agent: {instructions: "Typed while saving", sandbox: {credentials: bindings}},
                },
            },
        })
    })
})
