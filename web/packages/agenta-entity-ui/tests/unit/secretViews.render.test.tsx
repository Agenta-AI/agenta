/**
 * The secrets flow: "Attach a secret" with its scope tags, the New secret view, and the section's
 * remove.
 */
import {act, createElement} from "react"

import {PaneShell} from "@agenta/ui/pane"
import {ViewStackHost, useViewStack, type ViewDef, type ViewTarget} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider, type PrimitiveAtom} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

const {writer, fx} = vi.hoisted(() => ({
    writer: {
        agent: {} as Record<string, unknown>,
        schema: null as unknown,
        revisionId: "rev-1",
        readOnly: false,
        update: null as unknown as (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ) => boolean,
    },
    fx: {
        project: [] as Record<string, unknown>[],
        organization: [] as Record<string, unknown>[],
        requirements: null as unknown as PrimitiveAtom<unknown[] | null>,
        own: [] as Record<string, unknown>[],
        access: "on" as string,
        commits: [] as {revisionId: string; bindings: unknown[]}[],
        commitError: null as string | null,
        choices: [] as unknown[],
        choiceOk: true,
        saved: [] as Record<string, unknown>[],
        /** The HTTP status of a refused vault save. */
        saveStatus: null as number | null,
        order: [] as string[],
        discarded: [] as string[],
        vaultFailed: false,
        vaultRetries: 0,
        /** What the read on open waits for. */
        vaultRead: undefined as Promise<void> | undefined,
        setDirty: null as unknown as (dirty: boolean) => void,
    },
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigWriter: () => writer,
    }),
)
vi.mock("@agenta/entities/secret", async (original) => {
    const {atom} = await import("jotai")
    return {
        ...(await original<object>()),
        useVaultSecret: () => ({
            namedSecrets: fx.project,
            loading: false,
            loadFailed: fx.vaultFailed,
            fetching: false,
            mutate: async () => {
                fx.vaultRetries += 1
                await fx.vaultRead
            },
            handleModifyNamedSecret: async (row: Record<string, unknown>) => {
                // A fast answer, as a local server gives: one frame after the click.
                await new Promise((resolve) => requestAnimationFrame(resolve))
                if (fx.saveStatus)
                    throw Object.assign(new Error("Slug taken"), {statusCode: fx.saveStatus})
                fx.saved.push(row)
                fx.order.push("vault")
                return "new-secret-id"
            },
        }),
        personalAccountsAccessAtom: atom(() => fx.access),
        vaultSecretsWithOrganizationQueryAtom: atom(() => ({
            data: [...fx.project, ...fx.organization],
        })),
        personalNamedSecretsAtom: atom(() => fx.own),
        personalSecretsQueryAtom: atom(() => ({
            data: fx.own,
            errorUpdateCount: 0,
            isFetching: false,
        })),
    }
})
vi.mock("@agenta/entities/workflow", async (original) => {
    const {atom} = await import("jotai")
    const actual = await original<typeof import("@agenta/entities/workflow")>()
    const dirty = atom(false)
    fx.setDirty = (next) => store.set(dirty, next)
    const workflowId = atom("wf-1")
    const requirements = atom<unknown[] | null>(null)
    fx.requirements = requirements
    return {
        ...actual,
        agentRequirementsAtomFamily: () => requirements,
        invalidateAgentRequirements: async () => undefined,
        commitAgentCredentialsAtom: atom(
            null,
            async (_get, _set, input: {revisionId: string; bindings: unknown[]}) => {
                fx.order.push("commit")
                if (fx.commitError)
                    throw Object.assign(new Error("Status code: 400"), {
                        body: {detail: fx.commitError},
                    })
                fx.commits.push(input)
                return {revisionId: "rev-2"}
            },
        ),
        workflowMolecule: {
            ...actual.workflowMolecule,
            selectors: {
                ...actual.workflowMolecule.selectors,
                isDirty: () => dirty,
                workflowId: () => workflowId,
            },
            actions: {
                ...actual.workflowMolecule.actions,
                discard: atom(null, (_get, _set, revisionId: string) => {
                    fx.discarded.push(revisionId)
                }),
            },
        },
    }
})
vi.mock("../../src/accounts/useAccountChoice", () => ({
    useAccountChoice: () => ({
        choose: async (pick: unknown) => {
            fx.order.push("choice")
            fx.choices.push(pick)
            return fx.choiceOk
        },
        busy: false,
        failed: false,
    }),
}))
vi.mock("../../src/accounts/useItemAccount", () => ({
    useItemAccount: () => ({workflowId: "wf-1", account: undefined, loading: false, failed: false}),
}))
vi.mock("@agenta/editor/drill-in", async (original) => ({
    ...(await original<object>()),
    useDrillInUI: () => ({permissions: {canEditSecrets: true}}),
}))

import {PhoneSectionsContext} from "../../src/DrillInView/SchemaControls/agentTemplate/phoneSections"
import {useSecretsSection} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/SecretsSection"
import {
    AgentSecretAttachmentModal,
    type AgentSecretAttachmentModalProps,
} from "../../src/secret/AgentSecretAttachmentModal"
import {SecretFormDialog, type SecretFormDialogProps} from "../../src/secret/SecretFormDialog"
import {secretAttachView} from "../../src/secret/views/secretAttachView"
import {mcpSecretName, secretFormView} from "../../src/secret/views/secretFormView"

import {
    byText,
    change,
    click,
    findByText,
    findCurrentCrumb,
    isOff,
    keyDown,
    waitFor,
} from "./domHelpers"

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}

// The view bodies load on first open; load them once up front so no test pays for it.
beforeAll(async () => {
    await Promise.all([
        import("../../src/secret/views/SecretAttachViewBody"),
        import("../../src/secret/views/SecretFormViewBody"),
    ])
}, 60_000)

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}
const PROJECT: ViewTarget = {kind: "project"}

const Opener = <P,>({view, params, target}: {view: ViewDef<P>; params: P; target: ViewTarget}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, params, target)}>open</button>
}

let root: Root
let store = createStore()
let host: HTMLDivElement
const mount = async (element: ReturnType<typeof createElement>) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={store}>{element}</Provider>
            </QueryClientProvider>,
        ),
    )
}
const openIn = async <P,>(view: ViewDef<P>, params: P, target: ViewTarget) => {
    await mount(
        <PaneShell layout={{kind: "page"}}>
            <ViewStackHost rootTitle="Agent">
                <Opener view={view} params={params} target={target} />
            </ViewStackHost>
        </PaneShell>,
    )
    await click(byText("open"))
}
/** Opens a Radix select with the keyboard and picks the option whose text starts with `text`. */
const choose = async (trigger: Element | null, text: string) => {
    expect(trigger).toBeTruthy()
    await keyDown(trigger!, "ArrowDown")
    await click(
        [...document.querySelectorAll('[role="option"]')].find((node) =>
            node.textContent?.startsWith(text),
        ),
    )
}
const options = async (trigger: Element) => {
    await keyDown(trigger, "ArrowDown")
    return [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent)
}
const saveButton = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)
const envField = () => document.querySelector<HTMLInputElement>("#agent-secret-attach-env")!
const secretSelect = () => document.querySelector("#agent-secret-attach-secret")

const billing = {
    id: "s1",
    slug: "billing-prod",
    name: "billing-prod",
    format: "text",
    defaultEnvVar: "BILLING_API_KEY",
    type: "custom_secret",
}
const githubBot = {id: "s2", slug: "github-bot", name: "github-bot", format: "text"}
const mine = {id: "u1", slug: "my-github-token", name: "my-github-token", format: "text"}

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.hasPointerCapture = () => false
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    store = createStore()
    writer.agent = {sandbox: {kind: "local", credentials: []}}
    writer.schema = null
    writer.readOnly = false
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
        return true
    })
    Object.assign(fx, {
        project: [billing, githubBot],
        organization: [],
        own: [mine],
        access: "on",
        commits: [],
        commitError: null,
        choices: [],
        choiceOk: true,
        saved: [],
        saveStatus: null,
        order: [],
        discarded: [],
        vaultFailed: false,
        vaultRetries: 0,
        vaultRead: undefined,
    })
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Attach a secret: the list and the owner chips", () => {
    it("lists project secrets as Project, own secrets as Only me, and Create new secret last", async () => {
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        expect(await options(secretSelect()!)).toEqual([
            "billing-prodProject",
            "github-botProject",
            "my-github-tokenOnly me",
            "Create new secret",
        ])
        expect(document.body.textContent).not.toContain("Each person's own secret")
    })

    it("with personal accounts off, lists only the secrets for everyone", async () => {
        fx.access = "off"
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        expect(await options(secretSelect()!)).toEqual([
            "billing-prodProject",
            "github-botProject",
            "Create new secret",
        ])
    })

    it("a failed read is an error with Retry, not an empty vault", async () => {
        Object.assign(fx, {project: [], own: [], vaultFailed: true})
        await openIn(secretAttachView, {}, AGENT)
        await findByText("Could not load secrets")
        expect(document.querySelector("#agent-secret-attach-name")).toBeNull()
        const before = fx.vaultRetries
        await click(document.querySelector('[role="alert"] button'))
        expect(fx.vaultRetries).toBe(before + 1)
    })

    it("loads as Secret and Environment variable, also with nothing cached to pick from", async () => {
        let answer = () => undefined as void
        Object.assign(fx, {
            project: [],
            own: [],
            vaultRead: new Promise<void>((resolve) => (answer = resolve)),
        })
        await openIn(secretAttachView, {}, AGENT)
        const skeleton = () => document.querySelector('[data-testid="secret-attach-skeleton"]')
        expect(skeleton()?.children).toHaveLength(2)
        await act(async () => answer())
        expect(skeleton()).toBeNull()
    })

    it("opens on Create new secret when there is nothing to pick", async () => {
        fx.project = []
        fx.own = []
        await openIn(secretAttachView, {}, AGENT)
        await findByText("Name", "label span")
        expect(saveButton("Save and attach")).toBeTruthy()
    })
})

describe("Attach a secret: the attach", () => {
    it("a secret for everyone attaches by slug and saves a version at once", async () => {
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "billing-prod")
        expect(envField().value).toBe("BILLING_API_KEY")
        await click(saveButton("Attach"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.commits[0]).toEqual({
            revisionId: "rev-1",
            bindings: [
                {secret: {slug: "billing-prod"}, binding: {type: "env", name: "BILLING_API_KEY"}},
            ],
        })
        expect(fx.choices).toEqual([])
    })

    it("an own secret stores the account choice first, then attaches each person's own value", async () => {
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "my-github-token")
        await change(envField(), "GITHUB_TOKEN")
        await click(saveButton("Attach"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.order).toEqual(["choice", "commit"])
        expect(fx.choices).toEqual([{secretId: "u1"}])
        expect(fx.commits[0]!.bindings).toEqual([
            {secret: {account_source: "user"}, binding: {type: "env", name: "GITHUB_TOKEN"}},
        ])
    })

    it("the variable follows the picked secret, also when it is the person's own", async () => {
        fx.own = [{...mine, defaultEnvVar: "GITHUB_TOKEN"}]
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "billing-prod")
        expect(envField().value).toBe("BILLING_API_KEY")
        await choose(secretSelect(), "my-github-token")
        expect(envField().value).toBe("GITHUB_TOKEN")
    })

    it("Create new secret after a pick starts with no variable, not the picked one's", async () => {
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "billing-prod")
        expect(envField().value).toBe("BILLING_API_KEY")
        await choose(secretSelect(), "Create new secret")
        expect(envField().value).toBe("")
        expect(document.body.textContent).not.toContain("already attached")
    })

    it("a variable the person typed stays when the secret changes", async () => {
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "billing-prod")
        await change(envField(), "MY_KEY")
        await choose(secretSelect(), "my-github-token")
        expect(envField().value).toBe("MY_KEY")
    })

    it("when the account choice cannot be stored, saves no version", async () => {
        fx.choiceOk = false
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "my-github-token")
        await change(envField(), "GITHUB_TOKEN")
        await click(saveButton("Attach"))
        await findByText("Could not save your changes.")
        expect(fx.commits).toEqual([])
    })

    it("refuses a variable that starts with a digit or is already attached", async () => {
        writer.agent = {
            sandbox: {
                credentials: [{secret: {slug: "github-bot"}, binding: {type: "env", name: "GH"}}],
            },
        }
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "billing-prod")
        await change(envField(), "1TOKEN")
        expect(document.body.textContent).toContain(
            "Use letters, digits, and underscores; do not start with a digit.",
        )
        expect(isOff(saveButton("Attach"))).toBe(true)
        await change(envField(), "GH")
        expect(document.body.textContent).toContain(
            "This secret or environment variable is already attached.",
        )
        expect(isOff(saveButton("Attach"))).toBe(true)
    })

    it("edits an attachment in place, by its variable, with Save", async () => {
        writer.agent = {
            sandbox: {
                credentials: [
                    {secret: {slug: "github-bot"}, binding: {type: "env", name: "GH"}},
                    {secret: {slug: "github-bot"}, binding: {type: "env", name: "OTHER"}},
                ],
            },
        }
        await openIn(secretAttachView, {envVar: "GH"}, AGENT)
        await findCurrentCrumb("GH")
        expect(envField().value).toBe("GH")
        await choose(secretSelect(), "billing-prod")
        await click(saveButton("Save"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.commits[0]!.bindings).toEqual([
            {secret: {slug: "billing-prod"}, binding: {type: "env", name: "GH"}},
            {secret: {slug: "github-bot"}, binding: {type: "env", name: "OTHER"}},
        ])
    })
})

describe("Attach a secret: Save and attach", () => {
    const fillNew = async () => {
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "Create new secret")
        await change(document.querySelector("#agent-secret-attach-name")!, "CRM_TOKEN")
        await change(document.querySelector("#agent-secret-attach-value")!, "crm-value")
    }

    it("a new secret for everyone goes to the vault, then the agent attaches it", async () => {
        await fillNew()
        await click(byText("Project"))
        expect(envField().value).toBe("CRM_TOKEN")
        await click(saveButton("Save and attach"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.order).toEqual(["vault", "commit"])
        expect(fx.saved[0]).toMatchObject({name: "CRM_TOKEN", content: "crm-value"})
        expect(fx.saved[0]!.ownerKind).toBeUndefined()
        expect(fx.commits[0]!.bindings).toEqual([
            {secret: {slug: "crm-token"}, binding: {type: "env", name: "CRM_TOKEN"}},
        ])
    })

    it("a new secret for me is the person's own, and the agent takes each person's value", async () => {
        await fillNew()
        await click(saveButton("Save and attach"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.saved[0]!.ownerKind).toBe("user")
        expect(fx.order).toEqual(["vault", "choice", "commit"])
        expect(fx.choices).toEqual([{secretId: "new-secret-id"}])
        expect(fx.commits[0]!.bindings).toEqual([
            {secret: {account_source: "user"}, binding: {type: "env", name: "CRM_TOKEN"}},
        ])
    })

    it("saved but not attached: Retry in the toast attaches the saved secret, with no second one", async () => {
        fx.commitError = "boom"
        await fillNew()
        await click(byText("Project"))
        await click(saveButton("Save and attach"))
        const retry = await findByText("Retry")
        fx.commitError = null
        await click(retry)
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.saved).toHaveLength(1)
        expect(fx.commits[0]!.bindings).toEqual([
            {secret: {slug: "crm-token"}, binding: {type: "env", name: "CRM_TOKEN"}},
        ])
    })
})

describe("Attach a secret: an attachment that needs setup", () => {
    const missing = (reason = "not_found", namespace?: string, fix?: object) => [
        {
            kind: "secret",
            reference: {slug: "cloudflare-token", ...(namespace ? {namespace} : {})},
            reason,
            blocks_run: false,
            fix,
        },
    ]
    /** What the needs-setup check says, also under an open form. */
    const answer = (requirements: unknown[] | null) =>
        act(async () => store.set(fx.requirements, requirements))
    const openAttached = async (namespace?: string) => {
        writer.agent = {
            sandbox: {
                credentials: [
                    {
                        secret: {slug: "cloudflare-token", ...(namespace ? {namespace} : {})},
                        binding: {type: "env", name: "CLOUDFLARE_TOKEN"},
                    },
                ],
            },
        }
        await openIn(secretAttachView, {envVar: "CLOUDFLARE_TOKEN"}, AGENT)
        await findCurrentCrumb("CLOUDFLARE_TOKEN")
    }
    const valueField = () =>
        document.querySelector<HTMLTextAreaElement>("#agent-secret-attach-value")!

    it("asks for the value of a missing secret, and saves it under the same name", async () => {
        await answer(missing())
        await openAttached()
        await findByText('Add the secret "cloudflare-token"')
        const name = document.querySelector<HTMLInputElement>("#agent-secret-attach-name")!
        expect(name.value).toBe("cloudflare-token")
        expect(envField().value).toBe("CLOUDFLARE_TOKEN")
        expect(isOff(saveButton("Save"))).toBe(true)
        await change(valueField(), "a-value")
        await click(saveButton("Save"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        // Shared like the one it replaces, so the agent keeps the same reference.
        expect(fx.saved[0]!.ownerKind).toBeUndefined()
        expect(fx.commits[0]!.bindings).toEqual([
            {
                secret: {slug: "cloudflare-token"},
                binding: {type: "env", name: "CLOUDFLARE_TOKEN"},
            },
        ])
    })

    it("keeps the typed value while the check runs again", async () => {
        await answer(missing())
        await openAttached()
        await findByText('Add the secret "cloudflare-token"')
        await change(valueField(), "a-value")
        await answer(null)
        await answer(missing())
        expect(valueField().value).toBe("a-value")
        expect(isOff(saveButton("Save"))).toBe(false)
    })

    it("keeps the person's pick when the check answers late", async () => {
        await openAttached()
        await choose(secretSelect(), "github-bot")
        await answer(missing())
        await findByText('Add the secret "cloudflare-token"')
        expect(secretSelect()!.textContent).toContain("github-bot")
    })

    it("opens on a project secret that is meant for the variable", async () => {
        fx.project = [{...billing, defaultEnvVar: "CLOUDFLARE_TOKEN"}]
        await answer(missing())
        await openAttached()
        await waitFor(() => expect(secretSelect()?.textContent).toContain("billing-prod"))
        await click(saveButton("Save"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.commits[0]!.bindings).toEqual([
            {secret: {slug: "billing-prod"}, binding: {type: "env", name: "CLOUDFLARE_TOKEN"}},
        ])
    })

    it("does not save an organization secret that is not shared with the project", async () => {
        // Only a manager of the organization's secrets gets this reason.
        const fix = {can_connect: true, ask: {role: "organization_admin"}}
        await answer(missing("not_shared", "organization", fix))
        await openAttached("organization")
        await findByText('"cloudflare-token" is not shared with this project')
        expect(document.body.textContent).not.toContain("Ask an organization admin")
        expect(isOff(saveButton("Save"))).toBe(true)
    })

    it("attaches an organization secret with its namespace", async () => {
        fx.organization = [
            {...billing, id: "o1", slug: "org-key", name: "Org key", ownerKind: "organization"},
        ]
        await openIn(secretAttachView, {}, AGENT)
        await findCurrentCrumb("Attach a secret")
        await choose(secretSelect(), "Org key")
        await click(saveButton("Attach"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.commits[0]!.bindings).toEqual([
            {
                secret: {slug: "org-key", namespace: "organization"},
                binding: {type: "env", name: "BILLING_API_KEY"},
            },
        ])
    })
})

describe("New secret", () => {
    it("opens with the caller's name and says a taken name under Name until it changes", async () => {
        await openIn(secretFormView, {name: "ACME_API_KEY"}, PROJECT)
        await findCurrentCrumb("New secret")
        await change(document.querySelector("textarea")!, "sk-1")
        fx.saveStatus = 409
        await click(saveButton("Save"))
        await waitFor(() => expect(document.body.textContent).toContain("Another secret uses"))
        expect(isOff(saveButton("Save"))).toBe(true)
        fx.saveStatus = null
        await change(
            document.querySelector<HTMLInputElement>('input[value="ACME_API_KEY"]')!,
            "OTHER",
        )
        expect(document.body.textContent).not.toContain("Another secret uses")
        await click(saveButton("Save"))
        await waitFor(() => expect(fx.saved).toHaveLength(1))
        expect(fx.saved[0]).toMatchObject({name: "OTHER", content: "sk-1"})
        expect(fx.saved[0]!.ownerKind).toBeUndefined()
    })

    it("names an OAuth app's secret as that, not as an API key", () => {
        expect(mcpSecretName({serverName: "Acme", use: "key"})).toBe("ACME_API_KEY")
        expect(mcpSecretName({serverName: "Acme", use: "oauth_client"})).toBe(
            "ACME_OAUTH_CLIENT_SECRET",
        )
    })
})

const PHONE = {shownKey: "secrets", show: () => undefined}

const Section = ({
    bindings,
    saveDraft,
}: Pick<Parameters<typeof useSecretsSection>[0], "bindings" | "saveDraft">) => {
    const section = useSecretsSection({
        bindings,
        revisionId: "rev-1",
        canEditSecrets: true,
        openAttach: () => undefined,
        saveDraft,
    })
    return section ? (
        <>
            {section.notice}
            {section.content}
        </>
    ) : null
}

describe("Remove a secret attachment ", () => {
    it("a failure keeps the dialog open with the reason", async () => {
        fx.commitError = "conflict"
        await mount(
            <Section
                bindings={[
                    {
                        secret: {slug: "billing-prod"},
                        binding: {type: "env" as const, name: "BILLING_API_KEY"},
                    },
                ]}
            />,
        )
        await click(document.querySelector('button[aria-label="Remove BILLING_API_KEY"]'))
        expect(document.body.textContent).toContain("Remove BILLING_API_KEY from this agent?")
        expect(document.body.textContent).toContain("The secret stays in the project vault.")
        await click(saveButton("Remove"))
        await findByText("conflict")
        expect(document.body.textContent).toContain("Remove BILLING_API_KEY from this agent?")
        expect(fx.commits).toHaveLength(0)
        await click(saveButton("Cancel"))
        await waitFor(() => expect(document.body.textContent).not.toContain("from this agent?"))
    })
})

describe("an agent that changes while Remove is open", () => {
    it("keeps the dialog and says to save first", async () => {
        const binding = {secret: {slug: "billing-prod"}, binding: {type: "env" as const, name: "K"}}
        await mount(<Section bindings={[binding]} />)
        await click(document.querySelector('button[aria-label="Remove K"]'))
        await act(async () => fx.setDirty(true))
        await click(saveButton("Remove"))
        await findByText("Save or discard the agent changes first")
        expect(document.body.textContent).toContain("Remove K from this agent?")
        expect(fx.commits).toHaveLength(0)
    })
})

const isDiscard = (button: Element) => button.textContent === "Discard"

describe("the phone banner of an agent with unsaved changes", () => {
    it("asks before Discard, since it drops every change of the agent", async () => {
        const saveDraft = vi.fn(async () => false)
        await mount(
            <PhoneSectionsContext.Provider value={PHONE}>
                <Section bindings={[]} saveDraft={saveDraft} />
            </PhoneSectionsContext.Provider>,
        )
        await act(async () => fx.setDirty(true))
        await findByText("Save or discard first.")
        // A save that failed leaves the banner, ready for another try.
        await click(saveButton("Save"))
        await click(saveButton("Save"))
        expect(saveDraft).toHaveBeenCalledTimes(2)

        await click(saveButton("Discard"))
        await findByText("Discard all unsaved changes?")
        expect(fx.discarded).toEqual([])
        await click(saveButton("Cancel"))
        expect(fx.discarded).toEqual([])
        await click(saveButton("Discard"))
        await click([...document.querySelectorAll("button")].findLast(isDiscard))
        await waitFor(() => expect(fx.discarded).toEqual(["rev-1"]))
    })
})

describe("The secret dialog of Settings", () => {
    const show = (props: Partial<SecretFormDialogProps>) =>
        mount(<SecretFormDialog onClosed={() => undefined} {...props} />)

    it("an edit keeps Save off until a change", async () => {
        await show({secretId: "s1"})
        expect(isOff(saveButton("Save"))).toBe(true)
        await change(document.querySelector("textarea")!, "new-value")
        expect(isOff(saveButton("Save"))).toBe(false)
    })

    it("a failed save says so in the dialog, which keeps the value, and Retry saves it", async () => {
        fx.saveStatus = 500
        await show({secretId: "s1"})
        await change(document.querySelector("textarea")!, "new-value")
        await click(saveButton("Save"))
        const retry = await findByText("Retry", "[role=dialog] button")
        expect(document.querySelector("textarea")!.value).toBe("new-value")
        fx.saveStatus = null
        await click(retry)
        await waitFor(() => expect(fx.saved).toHaveLength(1))
    })

    it.each([
        ["Only me", "user"],
        ["Project", undefined],
    ])("a new secret for %s is saved with that owner", async (choice, ownerKind) => {
        await show({owners: ["user", "project"]})
        await change(document.querySelector("input")!, "CRM_TOKEN")
        await change(document.querySelector("textarea")!, "crm-value")
        await click(byText(choice))
        await click(saveButton("Create secret"))
        await waitFor(() => expect(fx.saved).toHaveLength(1))
        expect(fx.saved[0]!.ownerKind).toBe(ownerKind)
    })
})

describe("Attach a secret from the chat", () => {
    it("a failed attach says so in a toast over the form, which stays, and Retry sends it again", async () => {
        const commitBinding = vi
            .fn<AgentSecretAttachmentModalProps["commitBinding"]>()
            .mockRejectedValueOnce(
                Object.assign(new Error(), {statusCode: 409, body: {detail: "conflict"}}),
            )
            .mockResolvedValue({revisionId: "rev-2"})
        const onClose = vi.fn()
        await mount(
            <AgentSecretAttachmentModal
                open
                onClose={onClose}
                agentName="Billing agent"
                bindings={[]}
                baseRevisionId="rev-1"
                defaultOwner="project"
                commitBinding={commitBinding}
            />,
        )
        await choose(secretSelect(), "billing-prod")
        await change(envField(), "BILLING")
        await click(saveButton("Attach"))
        await findByText("conflict")
        expect(envField().value).toBe("BILLING")
        expect(onClose).not.toHaveBeenCalled()
        await click(byText("Retry", "button"))
        expect(commitBinding).toHaveBeenCalledTimes(2)
        expect(onClose).toHaveBeenCalledOnce()
    })
})

describe("The Secrets section", () => {
    it("a row that takes each person's own secret has the Only me chip", async () => {
        const env = (name: string) => ({type: "env" as const, name})
        await mount(
            <Section
                bindings={[
                    {secret: {slug: "github-bot"}, binding: env("SHARED")},
                    {secret: {account_source: "user"}, binding: env("OWN")},
                ]}
            />,
        )
        const rows = [...document.querySelectorAll('[data-slot="list-row"]')]
        expect(rows.map((row) => row.textContent?.includes("Only me"))).toEqual([false, true])
    })

    it("Remove saves a version without that attachment only", async () => {
        const bindings = [
            {
                secret: {slug: "billing-prod"},
                binding: {type: "env" as const, name: "BILLING_API_KEY"},
            },
            {secret: {slug: "github-bot"}, binding: {type: "env" as const, name: "GH"}},
        ]
        await mount(<Section bindings={bindings} />)
        const bins = [...document.querySelectorAll('button[aria-label^="Remove "]')]
        expect(bins).toHaveLength(2)
        await click(bins[1])
        await click(saveButton("Remove"))
        await waitFor(() => expect(fx.commits).toHaveLength(1))
        expect(fx.commits[0]).toEqual({revisionId: "rev-1", bindings: [bindings[0]]})
        await waitFor(() => expect(document.body.textContent).not.toContain("from this agent?"))
    })
})
