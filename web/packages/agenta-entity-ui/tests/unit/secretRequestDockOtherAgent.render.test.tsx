/**
 * The secret card of a builder request that names another agent (`agent`): the card binds the
 * secret to that agent's latest version, never to the chat's own agent.
 */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const state = vi.hoisted(() => ({
    bindings: [] as unknown[],
    secrets: [] as unknown[],
    personal: [] as unknown[],
    entityLoaded: true,
    ownAccount: undefined as unknown,
    dirty: false,
    access: "off",
    refetch: vi.fn(async () => ({isError: false})),
    commit: vi.fn(async () => ({revisionId: "rev-2"})),
    save: vi.fn(async () => "secret-1"),
    choose: vi.fn(async () => true),
    modal: {props: null as null | {open: boolean; request?: {envVar?: string}}},
    target: {
        data: {id: "rev-9", workflowId: "agent-9", parameters: null},
        isSuccess: true,
        isError: false,
    } as unknown,
    setQueryData: vi.fn(),
    invalidateQueries: vi.fn(),
    revisionKey: "",
    configurationOf: [] as string[],
}))

vi.mock("jotai", async (importOriginal) => {
    const actual = await importOriginal<typeof import("jotai")>()
    return {
        ...actual,
        // The faked entity atoms read with no arguments; real atoms (the language) read for real.
        useAtomValue: (atom: {read: (...args: unknown[]) => unknown}) =>
            atom.read.length === 0
                ? atom.read()
                : actual.useAtomValue(atom as Parameters<typeof actual.useAtomValue>[0]),
        useSetAtom: () => state.commit,
    }
})
vi.mock("jotai-tanstack-query", () => ({
    queryClientAtom: {
        read: () => ({
            setQueryData: state.setQueryData,
            invalidateQueries: state.invalidateQueries,
        }),
    },
}))
vi.mock("@agenta/shared/state", () => ({projectIdAtom: {read: () => "project-1"}}))
vi.mock("@agenta/entities/accountChoice", () => ({userItemKey: () => "key"}))
vi.mock("@agenta/entities/secret", () => ({
    CustomSecretFormat: {Text: "text", Json: "json"},
    isUserSecretBinding: (item: {secret: {account_source?: string}}) =>
        item.secret.account_source === "user",
    personalAccountsAccessAtom: {read: () => state.access},
    personalNamedSecretsAtom: {read: () => state.personal},
    useVaultSecret: () => ({
        namedSecrets: state.secrets,
        loading: false,
        mutate: state.refetch,
        handleModifyNamedSecret: state.save,
    }),
}))
vi.mock("@agenta/entities/workflow", () => ({
    commitAgentCredentialsAtom: {},
    retrievedWorkflowRevisionFamilyKey: (refs: unknown) => JSON.stringify(refs),
    retrievedWorkflowRevisionQueryKey: (projectId: string, key: string) => [
        "workflows",
        "retrieved-revision",
        projectId,
        key,
    ],
    retrievedWorkflowRevisionQueryAtomFamily: (key: string) => {
        state.revisionKey = key
        return {read: () => state.target}
    },
    workflowMolecule: {
        selectors: {
            configuration: (revisionId: string) => {
                state.configurationOf.push(revisionId)
                return {read: () => ({agent: {sandbox: {credentials: state.bindings}}})}
            },
            isDirty: () => ({read: () => state.dirty}),
            artifactName: () => ({read: () => "Job Hunt Research Assistant"}),
            data: () => ({read: () => (state.entityLoaded ? {id: "rev-9"} : undefined)}),
            workflowId: () => ({read: () => "agent-9"}),
        },
    },
}))
vi.mock("@agenta/ui/app-message", () => ({
    message: {error: vi.fn(), success: vi.fn(), warning: vi.fn()},
}))
vi.mock("../../src/accounts/useAccountChoice", () => ({
    useAccountChoice: () => ({choose: state.choose}),
}))
vi.mock("../../src/accounts/useItemAccount", () => ({
    useItemAccount: () => ({account: state.ownAccount}),
}))
vi.mock("../../src/secret/AgentSecretAttachmentModal", () => ({
    AgentSecretAttachmentModal: (props: {open: boolean; request?: {envVar?: string}}) => {
        state.modal.props = props
        return props.open ? createElement("div", {"data-testid": "modal"}) : null
    },
}))

// These modules build jotai stores on import, which the jotai mock above cannot provide.
vi.mock("../../src/secret/CreateSecretDrawer", () => ({CreateSecretDrawer: () => null}))
vi.mock("../../src/secret/OwnerRadioGroup", () => ({OwnerRadioGroup: () => null}))
vi.mock("../../src/secret/SecretForm/SecretForm", () => ({SecretForm: () => null}))

import {SecretRequestDock} from "../../src/clientTools/SecretRequestDock"

const input = {
    name: "Tavily API key",
    env_var: "TAVILY_API_KEY",
    reason: "Tavily search needs an API key to find job postings.",
    agent: "job-hunt",
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let onOutput: ReturnType<typeof vi.fn>
let onAdopt: ReturnType<typeof vi.fn>

const flush = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))))

const mount = async (
    overrides: {input?: unknown; canEditSecrets?: boolean; settledFalse?: boolean} = {},
) => {
    onOutput = vi.fn(async () => (overrides.settledFalse ? false : true))
    onAdopt = vi.fn()
    await act(async () => {
        root.render(
            createElement(SecretRequestDock, {
                meta: {
                    toolCallId: "call-1",
                    toolName: "request_secret",
                    renderKind: "secret",
                    state: "input-available",
                    input: overrides.input ?? input,
                    settled: false,
                } as never,
                revisionId: "rev-1",
                canEditSecrets: overrides.canEditSecrets ?? true,
                onAdoptRevision: onAdopt,
                onOutput,
            }),
        )
    })
    await flush()
}

const button = (label: string) =>
    [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)
const valueField = () => host.querySelector<HTMLTextAreaElement>('[aria-label="Secret value"]')

const typeInto = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = Object.getPrototypeOf(field)
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value)
        field.dispatchEvent(new Event("input", {bubbles: true}))
    })
}
const click = async (target?: HTMLElement) => {
    await act(async () => void target?.click())
    await flush()
}
beforeEach(() => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
    state.bindings = []
    state.secrets = []
    state.personal = []
    state.entityLoaded = true
    state.ownAccount = undefined
    state.dirty = false
    state.access = "off"
    state.modal.props = null
    state.target = {
        data: {id: "rev-9", workflowId: "agent-9", parameters: null},
        isSuccess: true,
        isError: false,
    }
    state.revisionKey = ""
    state.setQueryData.mockReset()
    state.invalidateQueries.mockReset()
    state.configurationOf = []
    state.refetch.mockReset().mockResolvedValue({isError: false})
    state.commit.mockReset().mockResolvedValue({revisionId: "rev-2"})
    state.save.mockReset().mockResolvedValue("secret-1")
    state.choose.mockReset().mockResolvedValue(true)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
})

describe("a secret for another agent", () => {
    it("names the agent and binds the secret to its latest version", async () => {
        await mount()
        expect(JSON.parse(state.revisionKey)).toEqual({workflow: {slug: "job-hunt"}})
        expect(state.configurationOf).toContain("rev-9")
        expect(host.textContent).toContain("For Job Hunt Research Assistant")

        await typeInto(valueField()!, "tvly-key")
        await click(button("Save"))

        expect(state.commit).toHaveBeenCalledExactlyOnceWith({
            revisionId: "rev-9",
            bindings: [
                {secret: {slug: "tavily-api-key"}, binding: {type: "env", name: "TAVILY_API_KEY"}},
            ],
        })
        // The chat's own agent does not move to the other agent's version; the target is read again.
        expect(onAdopt).not.toHaveBeenCalled()
        const queryKey = ["workflows", "retrieved-revision", "project-1", state.revisionKey]
        expect(state.setQueryData.mock.calls[0][0]).toEqual(queryKey)
        expect(state.setQueryData.mock.calls[0][1]({id: "rev-9", workflowId: "agent-9"})).toEqual({
            id: "rev-2",
            workflowId: "agent-9",
        })
        expect(onOutput).toHaveBeenCalledExactlyOnceWith({
            toolName: "request_secret",
            toolCallId: "call-1",
            output: {
                status: "configured",
                secret: {slug: "tavily-api-key"},
                env_var: "TAVILY_API_KEY",
                revision_id: "rev-2",
                agent: {id: "agent-9", name: "Job Hunt Research Assistant"},
            },
        })
    })

    it("looks an id up as an id", async () => {
        await mount({input: {...input, agent: "01a1c0de-5a7e-4c3b-9f1e-2b8d6e4f0a11"}})
        expect(JSON.parse(state.revisionKey)).toEqual({
            workflow: {id: "01a1c0de-5a7e-4c3b-9f1e-2b8d6e4f0a11"},
        })
    })

    it("says only editors can add it when the person cannot", async () => {
        await mount({canEditSecrets: false})
        expect(valueField()).toBeNull()
        expect(host.textContent).toContain("You do not have permission to add this secret.")
    })

    it("answers with an error and shows nothing to fill for an unknown agent", async () => {
        state.target = {data: null, isSuccess: true, isError: false}
        await mount()
        expect(valueField()).toBeNull()
        expect(host.textContent).toContain("No agent matches job-hunt.")
        expect(button("Not now")).toBeDefined()
        expect(onOutput).toHaveBeenCalledExactlyOnceWith({
            toolName: "request_secret",
            toolCallId: "call-1",
            output: expect.objectContaining({
                status: "error",
                error: "agent_not_found",
                agent: "job-hunt",
            }),
        })
    })

    it("leaves the call open when the read fails", async () => {
        state.target = {
            data: undefined,
            isSuccess: false,
            isError: true,
            error: new Error("offline"),
        }
        await mount()
        expect(valueField()).toBeNull()
        expect(host.textContent).toContain("Secret setup unavailable")
        expect(onOutput).not.toHaveBeenCalled()
        await click(button("Not now"))
        expect(onOutput.mock.calls[0][0].output).toEqual({status: "cancelled"})
    })

    it("answers with an error for a 404", async () => {
        state.target = {data: undefined, isSuccess: false, isError: true, error: {statusCode: 404}}
        await mount()
        expect(onOutput.mock.calls[0][0].output.error).toBe("agent_not_found")
    })

    it("waits while the agent loads", async () => {
        state.target = {data: undefined, isSuccess: false, isError: false}
        await mount()
        expect(valueField()).toBeNull()
        expect(host.textContent).toContain("Checking")
        expect(onOutput).not.toHaveBeenCalled()
    })
})
