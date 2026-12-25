/** The secret dock in a real stack: every path a person takes, against a mocked vault and agent. */
import {createElement} from "react"

import {act, cleanup, fireEvent, screen, waitFor} from "@testing-library/react"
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
    commitDraft: vi.fn(async () => ({success: true, newRevisionId: "rev-draft"})),
    save: vi.fn(async (): Promise<string> => "secret-1"),
    choose: vi.fn(async () => true),
    modal: {props: null as null | {open: boolean; onCreateNew?: () => void}},
    target: {
        data: {id: "rev-9", workflowId: "agent-9"},
        isSuccess: true,
        isError: false,
    } as unknown,
    commitAtom: {kind: "commit-credentials"},
    draftAtom: {kind: "commit-draft"},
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
        useSetAtom: (atom: unknown) =>
            atom === state.commitAtom
                ? state.commit
                : atom === state.draftAtom
                  ? state.commitDraft
                  : actual.useSetAtom(atom as Parameters<typeof actual.useSetAtom>[0]),
    }
})
vi.mock("@agenta/entities/accountChoice", () => ({userItemKey: () => "key"}))
vi.mock("@agenta/entities/secret", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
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
vi.mock("@agenta/entities/workflow", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    commitAgentCredentialsAtom: state.commitAtom,
    commitWorkflowRevisionAtom: state.draftAtom,
    retrievedWorkflowRevisionFamilyKey: (refs: unknown) => JSON.stringify(refs),
    retrievedWorkflowRevisionQueryKey: () => ["revision"],
    retrievedWorkflowRevisionQueryAtomFamily: () => ({read: () => state.target}),
    workflowMolecule: {
        selectors: {
            configuration: () => ({
                read: () => ({agent: {sandbox: {credentials: state.bindings}}}),
            }),
            isDirty: () => ({read: () => state.dirty}),
            artifactName: () => ({read: () => "Billing agent"}),
            data: () => ({read: () => (state.entityLoaded ? {id: "rev-1"} : undefined)}),
            workflowId: () => ({read: () => "agent-1"}),
        },
    },
}))
vi.mock("@agenta/shared/api/hostQueryClient", () => ({
    getHostQueryClient: () => ({setQueryData: vi.fn(), invalidateQueries: vi.fn()}),
}))
vi.mock("@agenta/ui/app-message", () => ({
    message: {error: vi.fn(), success: vi.fn(), warning: vi.fn()},
}))
vi.mock("@agenta/entity-ui/secret", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useAccountChoice: () => ({choose: state.choose}),
    useItemAccount: () => ({account: state.ownAccount}),
    AgentSecretAttachmentModal: (props: {open: boolean; onCreateNew?: () => void}) => {
        state.modal.props = props
        return props.open ? createElement("div", {"data-testid": "modal"}) : null
    },
}))

import {SecretDock, type SecretDockProps} from "../../../src/dock/secret"

import {dockEntry, renderDocks} from "./renderDock"

const input = {name: "Stripe key", env_var: "STRIPE_KEY", reason: "To bill the customer."}
const stripeRow = {id: "s1", name: "Stripe key", slug: "stripe-key", format: "text"}
const stripeBinding = {secret: {slug: "stripe-key"}, binding: {type: "env", name: "STRIPE_KEY"}}

let settle: ReturnType<typeof vi.fn>
let onAdopt: ReturnType<typeof vi.fn>
let openNewSecret: ReturnType<typeof vi.fn>

const mount = async (overrides: Partial<SecretDockProps> & {input?: unknown} = {}) => {
    settle = vi.fn(async () => true)
    onAdopt = vi.fn()
    openNewSecret = vi.fn()
    const {input: requestInput = input, ...props} = overrides
    const entries = () => [
        dockEntry(
            "call-1",
            () => (
                <SecretDock
                    meta={
                        {
                            toolCallId: "call-1",
                            toolName: "request_secret",
                            state: "input-available",
                            input: requestInput,
                            settled: false,
                        } as never
                    }
                    settle={settle}
                    revisionId="rev-1"
                    onAdoptRevision={onAdopt}
                    canEditSecrets
                    agentShared={false}
                    openNewSecret={openNewSecret}
                    access={{kind: "can-answer"}}
                    {...props}
                />
            ),
            {kind: "secret", name: "Stripe key", status: "Needs a secret"},
        ),
    ]
    renderDocks(entries())
    // The vault read resolves in microtasks, so fake timers can run alongside.
    await act(async () => {
        for (let step = 0; step < 5; step += 1) await Promise.resolve()
    })
}

const valueField = () => screen.getByLabelText("Secret value") as HTMLTextAreaElement
const type = (value: string) => fireEvent.change(valueField(), {target: {value}})
const press = (name: string) => fireEvent.click(screen.getByRole("button", {name}))
const output = (call = 0) =>
    (settle.mock.calls[call][0] as {output: Record<string, unknown>}).output

beforeEach(() => {
    state.bindings = []
    state.secrets = []
    state.personal = []
    state.entityLoaded = true
    state.ownAccount = undefined
    state.dirty = false
    state.access = "off"
    state.modal.props = null
    state.target = {data: {id: "rev-9", workflowId: "agent-9"}, isSuccess: true, isError: false}
    state.refetch.mockReset().mockResolvedValue({isError: false})
    state.commit.mockReset().mockResolvedValue({revisionId: "rev-2"})
    state.commitDraft.mockReset().mockResolvedValue({success: true, newRevisionId: "rev-draft"})
    state.save.mockReset().mockResolvedValue("secret-1")
    state.choose.mockReset().mockResolvedValue(true)
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe("a new secret", () => {
    it("titles the dock with the secret and names the variable in the sentence", async () => {
        await mount()
        expect(screen.getByRole("heading").textContent).toBe("Stripe key")
        expect(
            screen.getByText(
                /^The agent needs your Stripe key\. To bill the customer\. It is saved as/,
            ),
        ).toBeTruthy()
        expect(
            screen.getByRole("button", {name: "Change the variable name STRIPE_KEY"}),
        ).toBeTruthy()
        expect(screen.getByText("You cannot see the value again after you save it")).toBeTruthy()
    })

    it("draws a web address in the reason as a short link that opens in a new tab", async () => {
        await mount({
            input: {...input, reason: "Create a token at https://www.github.com/settings/tokens/."},
        })
        const link = screen.getByRole("link", {name: "github.com/settings/tokens"})
        expect(link.getAttribute("href")).toBe("https://www.github.com/settings/tokens/")
        expect(link.getAttribute("target")).toBe("_blank")
        expect(link.getAttribute("rel")).toBe("noopener noreferrer")
        expect(link.parentElement?.textContent).toContain(
            "github.com/settings/tokens. It is saved as",
        )
    })

    it("masks the value and the eye shows it", async () => {
        await mount()
        type("sk-live-0123456789")
        expect(valueField().dataset.masked).toBe("true")
        // The dots and the text wrap alike, so a long value keeps the field's height.
        const looks = () =>
            valueField().className.replace("[-webkit-text-security:disc]", "").trim()
        const masked = looks()
        press("Show value")
        expect(valueField().dataset.masked).toBeUndefined()
        expect(valueField().className).toContain("font-mono")
        expect(looks()).toBe(masked)
        press("Hide value")
        expect(valueField().dataset.masked).toBe("true")
    })

    it("keeps Save secret off until there is a value, and trims a paste", async () => {
        await mount()
        expect(
            (screen.getByRole("button", {name: "Save secret"}) as HTMLButtonElement).disabled,
        ).toBe(true)
        fireEvent.paste(valueField(), {clipboardData: {getData: () => "  sk_live_1\n"}})
        expect(valueField().value).toBe("sk_live_1")
        expect(
            (screen.getByRole("button", {name: "Save secret"}) as HTMLButtonElement).disabled,
        ).toBe(false)
    })

    it("saves, attaches and answers in one step", async () => {
        await mount()
        type("sk_live_1")
        press("Save secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.save).toHaveBeenCalledWith(
            expect.objectContaining({name: "Stripe key", content: "sk_live_1"}),
        )
        expect(state.commit).toHaveBeenCalledWith({
            revisionId: "rev-1",
            bindings: [{secret: {slug: "stripe-key"}, binding: {type: "env", name: "STRIPE_KEY"}}],
        })
        expect(onAdopt).toHaveBeenCalledWith("rev-2")
        expect(output()).toEqual({
            status: "configured",
            secret: {slug: "stripe-key"},
            env_var: "STRIPE_KEY",
            revision_id: "rev-2",
        })
    })

    it("saves on ⌘↵ from the field, while ↵ stays a new line", async () => {
        await mount()
        type("sk_live_1")
        fireEvent.keyDown(valueField(), {key: "Enter"})
        expect(state.save).not.toHaveBeenCalled()
        fireEvent.keyDown(valueField(), {key: "Enter", metaKey: true})
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    })

    it("keeps the value and shows the banner when the save fails", async () => {
        state.save.mockRejectedValueOnce(new Error("boom"))
        await mount()
        type("sk_live_1")
        press("Save secret")
        await waitFor(() =>
            expect(screen.getByRole("alert").textContent).toBe("The secret was not saved."),
        )
        expect(valueField().value).toBe("sk_live_1")
        expect(screen.getByRole("button", {name: "Save secret"})).toBeTruthy()
        expect(settle).not.toHaveBeenCalled()
    })

    it("offers the saved secret or a new name when the name is taken", async () => {
        state.save.mockRejectedValueOnce(Object.assign(new Error("taken"), {statusCode: 409}))
        await mount()
        type("sk_live_1")
        press("Save secret")
        await waitFor(() =>
            expect(
                screen.getByText("This project already has a secret called Stripe key."),
            ).toBeTruthy(),
        )
        press("Save under a new name")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.save).toHaveBeenLastCalledWith(expect.objectContaining({slug: "stripe-key-2"}))
    })

    it("retries only the attachment after a failed commit", async () => {
        state.commit.mockRejectedValueOnce(new Error("conflict"))
        await mount()
        type("sk_live_1")
        press("Save secret")
        await waitFor(() =>
            expect(screen.getByRole("alert").textContent).toBe(
                "The secret is saved, but it was not added to the agent.",
            ),
        )
        press("Try again")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.save).toHaveBeenCalledTimes(1)
        expect(state.commit).toHaveBeenCalledTimes(2)
    })

    it("refuses a bad variable name under the field", async () => {
        await mount()
        press("Change the variable name STRIPE_KEY")
        fireEvent.change(screen.getByRole("textbox", {name: "Variable name"}), {
            target: {value: "1BAD"},
        })
        expect(screen.getByRole("alert").textContent).toContain("do not start with a digit")
        type("sk_live_1")
        expect(
            (screen.getByRole("button", {name: "Save secret"}) as HTMLButtonElement).disabled,
        ).toBe(true)
    })

    it("commits the open agent edits first when the agent has some", async () => {
        state.dirty = true
        await mount()
        expect(screen.getByText(/with your unsaved agent changes/)).toBeTruthy()
        type("sk_live_1")
        press("Save secret and changes")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.commitDraft).toHaveBeenCalledWith({revisionId: "rev-1"})
        expect(state.commit).toHaveBeenCalledWith(
            expect.objectContaining({revisionId: "rev-draft"}),
        )
    })

    it("answers cancelled on Skip", async () => {
        await mount()
        press("Skip")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(output()).toEqual({status: "cancelled"})
    })
})

describe("scope", () => {
    it("defaults to Only you for a private agent and stores a personal secret as the choice", async () => {
        state.access = "on"
        await mount()
        expect(screen.getByRole("radio", {name: "Only you"}).getAttribute("aria-checked")).toBe(
            "true",
        )
        type("sk_live_1")
        press("Save secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.save).toHaveBeenCalledWith(expect.objectContaining({ownerKind: "user"}))
        expect(state.choose).toHaveBeenCalledWith({secretId: "secret-1"})
        expect(output().secret).toEqual({account_source: "user"})
    })

    it("defaults to Project for a shared agent and says the agent is shared", async () => {
        state.access = "on"
        await mount({agentShared: true})
        expect(screen.getByRole("radio", {name: "Project"}).getAttribute("aria-checked")).toBe(
            "true",
        )
        expect(
            screen.getByText(/is shared with this project\. It needs the Stripe key\./),
        ).toBeTruthy()
        type("sk_live_1")
        press("Save secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.save).toHaveBeenCalledWith(expect.not.objectContaining({ownerKind: "user"}))
    })
})

describe("a saved secret", () => {
    it("names the attached secret and uses it without a commit", async () => {
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        await mount()
        expect(screen.getByText("Uses the value you saved.")).toBeTruthy()
        expect(screen.getByRole("button", {name: "Change value"})).toBeTruthy()
        expect(screen.getByRole("button", {name: "Use another"})).toBeTruthy()
        press("Use secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.commit).not.toHaveBeenCalled()
        expect(output()).toEqual({
            status: "configured",
            secret: {slug: "stripe-key"},
            env_var: "STRIPE_KEY",
            revision_id: "rev-1",
        })
    })

    it("attaches a matching vault secret on Use secret", async () => {
        state.secrets = [stripeRow]
        await mount()
        press("Use secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(output().revision_id).toBe("rev-2")
    })

    it("warns that a changed value reaches every agent", async () => {
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        await mount()
        press("Change value")
        expect(
            screen.getByText("The new value is shared by every agent that uses this secret."),
        ).toBeTruthy()
        type("sk_new")
        press("Save secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.save).toHaveBeenCalledWith(
            expect.objectContaining({id: "s1", content: "sk_new"}),
        )
        expect(state.commit).not.toHaveBeenCalled()
    })

    it("on a phone, Change value in the sheet gives the focus to the field", async () => {
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: /max-width|coarse/.test(query),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        }))
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        await mount()
        press("More options")
        await act(async () => press("Change value"))
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
        expect(document.activeElement).toBe(valueField())
    })

    it("asks for a new value when the service refused the saved one, and can keep it", async () => {
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        await mount({input: {...input, rejected: true}})
        expect(screen.getByRole("alert").textContent).toContain(
            "The service refused the saved value.",
        )
        expect(valueField()).toBeTruthy()
        press("Keep saved value")
        press("Use secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    })

    it("sends Use another › new to the right pane, not a dialog", async () => {
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        await mount()
        press("Use another")
        expect(screen.getByTestId("modal")).toBeTruthy()
        act(() => state.modal.props?.onCreateNew?.())
        expect(openNewSecret).toHaveBeenCalledWith(
            {name: "Stripe key", envVar: "STRIPE_KEY", reason: "To bill the customer."},
            "project",
        )
        expect(screen.queryByTestId("modal")).toBeNull()
    })

    it("closes on its own when someone else attaches it", async () => {
        await mount()
        expect(valueField()).toBeTruthy()
        vi.useFakeTimers()
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        // Any render reads the agent again; a cleared field releases the held subject.
        type("x")
        type("")
        expect(screen.getByText("Someone added this secret in another place.")).toBeTruthy()
        expect(settle).not.toHaveBeenCalled()
        await act(async () => vi.advanceTimersByTime(2000))
        expect(output()).toMatchObject({status: "configured", secret: {slug: "stripe-key"}})
    })
})

describe("read-only", () => {
    it("shows a lock line and Skip only without edit_secret", async () => {
        await mount({canEditSecrets: false})
        expect(
            screen.getByText("Only project editors can add secrets. Ask one to add it, or skip."),
        ).toBeTruthy()
        expect(screen.queryByLabelText("Secret value")).toBeNull()
        expect(screen.getAllByRole("button").map((item) => item.textContent)).toEqual(["Skip"])
    })

    it("keeps Use secret for an attached secret", async () => {
        state.bindings = [stripeBinding]
        state.secrets = [stripeRow]
        await mount({canEditSecrets: false})
        expect(screen.getByText("Only project editors can change this secret.")).toBeTruthy()
        press("Use secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    })

    it("shows the host's lock line to a viewer who cannot answer", async () => {
        await mount({access: {kind: "read-only", line: "Waiting for Maya."}})
        expect(screen.getByText("Waiting for Maya.")).toBeTruthy()
        expect(screen.queryAllByRole("button")).toHaveLength(0)
    })
})

describe("docks that close on their own", () => {
    it("answers a malformed request after the reason shows", async () => {
        vi.useFakeTimers()
        await act(async () => {
            settle = vi.fn(async () => true)
        })
        renderDocks([
            dockEntry(
                "call-1",
                () => (
                    <SecretDock
                        meta={
                            {
                                toolCallId: "call-1",
                                toolName: "request_secret",
                                input: {},
                                settled: false,
                            } as never
                        }
                        settle={settle}
                        revisionId="rev-1"
                        onAdoptRevision={vi.fn()}
                        canEditSecrets
                        agentShared={false}
                        openNewSecret={vi.fn()}
                        access={{kind: "can-answer"}}
                    />
                ),
                {kind: "secret"},
            ),
        ])
        expect(screen.getByRole("heading").textContent).toBe("Needs a secret")
        expect(screen.getByText("The request has no variable name.")).toBeTruthy()
        expect(screen.queryAllByRole("button")).toHaveLength(0)
        expect(settle).not.toHaveBeenCalled()
        await act(async () => vi.advanceTimersByTime(2000))
        expect(output()).toMatchObject({status: "error", error: "invalid_request"})
    })

    it("answers nothing for a viewer who may not answer", async () => {
        state.target = {data: undefined, isSuccess: true, isError: false}
        vi.useFakeTimers()
        await mount({
            input: {...input, agent: "support-bot"},
            access: {kind: "read-only", line: "Waiting for Maya."},
        })
        await act(async () => vi.advanceTimersByTime(2500))
        expect(settle).not.toHaveBeenCalled()
        expect(screen.getByText("No agent matches support-bot.")).toBeTruthy()
    })

    it("answers agent_not_found for an unknown agent", async () => {
        state.target = {data: undefined, isSuccess: true, isError: false}
        vi.useFakeTimers()
        await mount({input: {...input, agent: "support-bot"}})
        expect(screen.getByText("No agent matches support-bot.")).toBeTruthy()
        await act(async () => vi.advanceTimersByTime(2000))
        expect(output()).toMatchObject({
            status: "error",
            error: "agent_not_found",
            agent: "support-bot",
        })
    })
})

describe("a secret for another agent", () => {
    it("names the agent and binds the secret to its latest version", async () => {
        await mount({input: {...input, agent: "billing"}})
        expect(screen.getByText("for Billing agent")).toBeTruthy()
        type("sk_live_1")
        press("Save secret")
        await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
        expect(state.commit).toHaveBeenCalledWith(expect.objectContaining({revisionId: "rev-9"}))
        expect(output().agent).toEqual({id: "agent-1", name: "Billing agent"})
        expect(onAdopt).not.toHaveBeenCalled()
    })

    it("offers Try again when the agent read fails", async () => {
        const refetch = vi.fn()
        state.target = {
            data: undefined,
            isSuccess: false,
            isError: true,
            error: {statusCode: 500},
            refetch,
        }
        await mount({input: {...input, agent: "billing"}})
        expect(screen.getByRole("alert").textContent).toBe("The secret setup did not load.")
        press("Try again")
        expect(refetch).toHaveBeenCalled()
    })
})
