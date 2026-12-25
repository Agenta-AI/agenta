/**
 * The model providers views: the list shows only what the project has, the catalog gives its place
 * to the picked provider's form (Save goes back to the list), and Agenta's own models are locked.
 */
import {act, createElement, useEffect, useRef} from "react"

import {ViewStackHost, useViewStack} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider, useSetAtom} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

import {providerSaveFollowUpAtom} from "../../src/secretProvider/views/providerSaveFollowUp"
import {
    providerConnectionView,
    providerListView,
} from "../../src/secretProvider/views/providerViews"

import {
    byText,
    change,
    click,
    crumb,
    currentCrumb,
    findByText,
    findCurrentCrumb,
    waitFor,
} from "./domHelpers"

const fixture = vi.hoisted(() => ({
    connections: [] as Record<string, unknown>[],
    saved: [] as string[],
    failSave: false,
    refreshed: 0,
    organization: [] as Record<string, unknown>[],
    vaultPending: false,
    afterSave: (() => undefined) as (id?: string) => void,
}))

vi.mock("@agenta/entities/secret", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<typeof import("@agenta/entities/secret")>()),
        providerConnectionsAtom: atom(() => fixture.connections),
        organizationProviderConnectionsAtom: atom(() => fixture.organization),
        refreshVaultSecretsAtom: atom(null, async () => {
            fixture.refreshed += 1
        }),
        vaultSecretsQueryAtom: atom(() => ({
            isPending: fixture.vaultPending,
            isError: false,
            refetch: () => undefined,
        })),
    }
})

vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const {atom} = await import("jotai")
    const candidates = atom(() => ({
        status: "ready",
        candidates: [{namespace: "builtin", harness: "pi_core"}],
        connections: [],
        capabilities: null,
        error: null,
    }))
    return {
        ...(await importOriginal<typeof import("@agenta/entities/workflow")>()),
        builtinModelEndpointsQueryAtom: atom(() => ({
            data: [
                {
                    slug: "agenta",
                    models: [
                        "google/gemini-3.8-flash",
                        "google/gemini-4-argon",
                        "google/gemini-3.7-flash",
                    ],
                },
            ],
        })),
        agentModelCandidatesAtomFamily: () => candidates,
        invalidateAgentRequirements: () => undefined,
    }
})

// The connection form is the provider keys milestone's; a key field stands in for it.
vi.mock("../../src/secretProvider/ProviderConnectionCard", () => ({
    default: ({
        kind,
        onSaveStateChange,
        onSaved,
    }: {
        kind: string
        onSaveStateChange: (state: unknown) => void
        onSaved: (id?: string) => void
    }) => {
        // The submit reads the latest callbacks, so the state is published once, not per render.
        const latest = useRef({onSaved, onSaveStateChange})
        latest.current = {onSaved, onSaveStateChange}
        useEffect(() => {
            latest.current.onSaveStateChange({
                blocked: null,
                dirty: true,
                submit: async () => {
                    if (fixture.failSave) return false
                    fixture.saved.push(kind)
                    latest.current.onSaved("new-id")
                    return true
                },
            })
        }, [kind])
        return createElement("input", {"aria-label": `key ${kind}`})
    },
}))

const Opener = () => {
    const stack = useViewStack()
    const setFollowUp = useSetAtom(providerSaveFollowUpAtom)
    return (
        <>
            <button onClick={() => void stack.open(providerListView, {}, {kind: "project"})}>
                open
            </button>
            <button
                onClick={() =>
                    void stack.open(providerListView, {runs: "prompts"}, {kind: "project"})
                }
            >
                open for prompts
            </button>
            {/* What Settings does when it opens on one connection. */}
            <button
                onClick={() =>
                    void stack.open(
                        providerConnectionView,
                        {kind: "openai", connectionId: "gone"},
                        {kind: "project"},
                    )
                }
            >
                open connection
            </button>
            {/* What a model picker in this stack does before it opens Model providers. */}
            <button onClick={() => setFollowUp({host: stack.open, run: fixture.afterSave})}>
                arm
            </button>
        </>
    )
}

let root: Root
let host: HTMLDivElement
const mountStack = async () => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={createStore()}>
                    <ViewStackHost rootTitle="Agent">
                        <Opener />
                    </ViewStackHost>
                </Provider>
            </QueryClientProvider>,
        ),
    )
}
const openList = async () => {
    await mountStack()
    await click(byText("open"))
    await findCurrentCrumb("Model providers")
}

// The catalog's search marks it.
const openAdd = async () => {
    await click(byText("Add provider", "button"))
    await findByText("", 'input[placeholder="Search providers"]')
}
// A connected provider's row has the same name above; the catalog row to connect is the last one.
const pickCatalogRow = async (name: string) =>
    click(
        [...document.querySelectorAll("[data-row-press]")]
            .filter((row) => row.textContent === name)
            .at(-1),
    )
const backOnList = () => findCurrentCrumb("Model providers")

const connection = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    kind: id.toLowerCase(),
    title: id,
    secretKind: "provider_key",
    hasStoredCredential: true,
    source: {},
    ...extra,
})

// The view bodies load on first open; load them once here so no test waits on the import.
beforeAll(async () => {
    await Promise.all([
        import("../../src/secretProvider/views/ProviderListViewBody"),
        import("../../src/secretProvider/views/ProviderAddViewBody"),
        import("../../src/secretProvider/views/ProviderConnectionViewBody"),
        import("../../src/secretProvider/views/BuiltinModelsViewBody"),
        import("../../src/secretProvider/views/SubscriptionTokenViewBody"),
    ])
}, 400_000)

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    fixture.saved = []
    fixture.failSave = false
    fixture.vaultPending = false
    fixture.organization = []
    fixture.refreshed = 0
    fixture.connections = [
        connection("ChatGPT", {
            kind: "chatgpt",
            subscription: {provider: "chatgpt", loginState: "ready"},
        }),
        connection("Claude", {
            kind: "claude",
            subscription: {provider: "claude", loginState: "expired"},
        }),
        connection("Anthropic"),
        connection("OpenAI"),
        connection("Org key", {scope: "organization"}),
    ]
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Model providers list", {timeout: 30_000}, () => {
    it("shows Agenta, the subscriptions and the API keys, with a state only where needed", async () => {
        await openList()
        const text = document.body.textContent ?? ""
        for (const part of ["Agenta", "Built-in", "Subscriptions", "API keys", "Anthropic"]) {
            expect(text).toContain(part)
        }
        const row = (name: string) =>
            byText(name, "[data-row-press]")?.closest("[data-group-row]")?.textContent
        expect(row("Claude")).toBe("ClaudeNeeds sign-in")
        expect(row("ChatGPT")).toBe("ChatGPT")
        expect(text.indexOf("Subscriptions")).toBeLessThan(text.indexOf("API keys"))
        // The organization's connection is not the project's to edit here.
        expect(text).not.toContain("Org key")
    })

    it("a picked provider replaces the add view; Save goes back to the list", async () => {
        await openList()
        await openAdd()
        const text = document.body.textContent ?? ""
        expect(text.indexOf("ChatGPT")).toBeLessThan(text.indexOf("Mistral AI"))
        expect(text).toContain("OpenAI-compatible endpoint")

        await pickCatalogRow("OpenAI")
        await findCurrentCrumb("OpenAI")
        // The form took the add view's place: the crumb goes Agent › Model providers › OpenAI.
        expect(crumb("Model providers")).toBeTruthy()
        expect(document.querySelector('input[placeholder="Search providers"]')).toBeNull()
        await change(await findByText("", 'input[aria-label="key openai"]'), "sk-test")
        await click(byText("Save connection"))
        await backOnList()
        expect(fixture.saved).toEqual(["openai"])
        // The list and the picker read the vault, so the save refreshes it.
        expect(fixture.refreshed).toBe(1)
    })

    it("a save runs the model picker's follow-up once, with the new id", async () => {
        const afterSave = vi.fn()
        fixture.afterSave = afterSave
        await openList()
        await click(byText("arm"))
        await openAdd()
        await pickCatalogRow("OpenAI")
        await findCurrentCrumb("OpenAI")
        await click(byText("Save connection"))
        await backOnList()

        expect(afterSave).toHaveBeenCalledTimes(1)
        expect(afterSave).toHaveBeenCalledWith("new-id")

        // A second save in the same visit does not run it again.
        await openAdd()
        await pickCatalogRow("OpenAI")
        await findCurrentCrumb("OpenAI")
        await click(byText("Save connection"))
        await backOnList()
        expect(afterSave).toHaveBeenCalledTimes(1)
    })

    it("leaving Model providers without a save drops the follow-up", async () => {
        const afterSave = vi.fn()
        fixture.afterSave = afterSave
        await openList()
        await click(byText("arm"))
        // Back to the root: the list closes.
        await click(crumb("Agent"))
        await click(byText("open"))
        await findCurrentCrumb("Model providers")
        await openAdd()
        await pickCatalogRow("OpenAI")
        await findCurrentCrumb("OpenAI")
        await click(byText("Save connection"))
        await backOnList()

        expect(afterSave).not.toHaveBeenCalled()
    })

    it("a failed save keeps the form open", async () => {
        fixture.failSave = true
        await openList()
        await openAdd()
        await pickCatalogRow("OpenAI")
        await change(await findByText("", 'input[aria-label="key openai"]'), "sk-test")
        await click(byText("Save connection"))
        await waitFor(() => expect(currentCrumb("OpenAI")).toBeTruthy())
        expect(currentCrumb("Model providers")).toBeUndefined()
        expect(fixture.saved).toEqual([])
    })

    it("search with no match says so and clears", async () => {
        await openList()
        await openAdd()
        const search = await findByText("", 'input[placeholder="Search providers"]')
        await change(search, "zzz")
        await findByText("No providers match “zzz”")
        await click(byText("Clear search", "button"))
        expect(byText("OpenAI-compatible endpoint", "[data-row-press]")).toBeTruthy()
    })

    it("a subscription row opens its sign-in one level down", async () => {
        await openList()
        await click(byText("Claude", "[data-row-press]"))
        await findCurrentCrumb("Claude")
        expect(crumb("Model providers")).toBeTruthy()
        expect(document.body.textContent).toContain("Paste the token the command prints")
    })

    it("the Agenta card lists every built-in model, locked and with no Save", async () => {
        await openList()
        await click(byText("Agenta", "[data-row-press]"))
        await findCurrentCrumb("Agenta")
        for (const model of [
            "google/gemini-3.8-flash",
            "google/gemini-4-argon",
            "google/gemini-3.7-flash",
        ]) {
            expect(document.body.textContent).toContain(model)
        }
        const boxes = [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')]
        expect(boxes.every((box) => box.disabled)).toBe(true)
        expect(byText("Save")).toBeUndefined()
        await click(crumb("Model providers"))
        await waitFor(() => expect(currentCrumb("Model providers")).toBeTruthy())
    })
})

describe("a saved connection's form", {timeout: 30_000}, () => {
    it("never shows an empty form in its place: a skeleton first, then that it is gone", async () => {
        fixture.vaultPending = true
        await mountStack()
        await click(byText("open connection"))
        await findByText("", '[role="status"][aria-label="Loading connection"]')
        expect(document.querySelector('input[aria-label="key openai"]')).toBeNull()

        fixture.vaultPending = false
        await mountStack()
        await click(byText("open connection"))
        await findByText("This connection is no longer here.")
        expect(document.querySelector('input[aria-label="key openai"]')).toBeNull()
        expect(byText("Save connection")).toBeUndefined()
    })
})

describe("Model providers for prompts", {timeout: 30_000}, () => {
    it("lists API keys only, and the organization's as agents only", async () => {
        fixture.organization = [connection("Org key", {scope: "organization"})]
        await mountStack()
        await click(byText("open for prompts"))
        await findCurrentCrumb("Model providers")
        const row = (name: string) => byText(name, "[data-row-press]")
        expect(row("OpenAI")).toBeTruthy()
        for (const name of ["ChatGPT", "Claude", "Agenta"]) expect(row(name)).toBeUndefined()
        expect(document.body.textContent).toContain("Org keyAgents only")
        expect(row("Org key")).toBeUndefined()

        await openAdd()
        for (const name of ["ChatGPT", "Claude", "Agenta"]) expect(row(name)).toBeUndefined()
        expect(row("OpenAI-compatible endpoint")).toBeTruthy()
    })
})
