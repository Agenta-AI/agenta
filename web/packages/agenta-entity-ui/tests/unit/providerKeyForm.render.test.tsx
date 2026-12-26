/**
 * The provider key form: the automatic key check (paste, blur, no duplicate, Stop), the answers
 * it shows, the Name field, Bedrock's API key and region, and the save state the form publishes.
 */
import {act, createElement, StrictMode} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {probeMutation, saveConnection, PROJECT_ATOM, CAPABILITIES_ATOM, PROBE_ATOM} = vi.hoisted(
    () => ({
        probeMutation: {isPending: false, mutateAsync: vi.fn()},
        saveConnection: vi.fn(),
        PROJECT_ATOM: {tag: "project"},
        CAPABILITIES_ATOM: {tag: "capabilities"},
        PROBE_ATOM: {tag: "probe"},
    }),
)

vi.mock("@agenta/entities/secret", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/secret")>()),
    probeProviderMutationAtom: PROBE_ATOM,
}))

vi.mock("@agenta/entities/workflow", () => ({
    harnessCapabilitiesAtomFamily: () => CAPABILITIES_ATOM,
}))

vi.mock("@agenta/shared/state", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/shared/state")>()),
    projectIdAtom: PROJECT_ATOM,
}))

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtomValue: (atom: unknown) => {
        if (atom === PROJECT_ATOM) return "project-1"
        if (atom === CAPABILITIES_ATOM)
            return {
                pi_core: {
                    providers: ["openai", "bedrock"],
                    models: {openai: ["gpt-5.5", "gpt-5.5-mini", "gpt-4.1"]},
                    default_models: {openai: ["gpt-5.5", "gpt-5.5-mini"]},
                },
            }
        if (atom === PROBE_ATOM) return probeMutation
        return null
    },
    useSetAtom: () => saveConnection,
}))

import ProviderConnectionCard, {
    type ProviderCardSaveState,
} from "../../src/secretProvider/ProviderConnectionCard"

import {SecretKind, type ProviderConnection} from "@agenta/entities/secret"

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let saveState: ProviderCardSaveState | null

const openaiConnection = (overrides: Partial<ProviderConnection> = {}): ProviderConnection =>
    ({
        id: "conn-1",
        slug: "openai",
        name: "OpenAI",
        kind: "openai",
        title: "OpenAI",
        secretKind: SecretKind.ProviderKey,
        hasStoredCredential: true,
        keyPreview: "sk-••••f2K",
        models: ["gpt-5.5"],
        source: {id: "conn-1", kind: "openai", key: "", hasKey: true},
        ...overrides,
    }) as unknown as ProviderConnection

const render = async (
    kind: string,
    {
        connection = null,
        connections = [],
        strict = false,
    }: {
        connection?: ProviderConnection | null
        connections?: ProviderConnection[]
        /** Under StrictMode, as the dev app renders: effects mount, unmount and mount again. */
        strict?: boolean
    } = {},
) => {
    const card = createElement(ProviderConnectionCard, {
        kind,
        connection,
        connections,
        onSaved: vi.fn(),
        onSaveStateChange: (state: ProviderCardSaveState) => {
            saveState = state
        },
    })
    await act(async () => {
        root.render(strict ? createElement(StrictMode, null, card) : card)
    })
}

type TextField = HTMLInputElement | HTMLTextAreaElement
const canSave = () => saveState?.blocked === null
const inputs = () => [...host.querySelectorAll<TextField>("input, textarea")]
/** The field under a label, found by its placeholder. */
const field = (placeholder: string) => {
    const found = inputs().find((input) => input.placeholder === placeholder)
    if (!found) throw new Error(`no field "${placeholder}"`)
    return found
}
const nameField = () => inputs()[0] as TextField
const text = () => host.textContent ?? ""
const button = (label: string) =>
    [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === label)

const setValue = (input: TextField, value: string) => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
    Object.getOwnPropertyDescriptor(prototype.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", {bubbles: true}))
}
const type = async (input: TextField, value: string) => {
    await act(async () => setValue(input, value))
}
const paste = async (input: TextField, value: string) => {
    await act(async () => {
        const event = new Event("paste", {bubbles: true, cancelable: true})
        Object.assign(event, {clipboardData: {getData: () => value}})
        // A secret field takes the paste itself; else the browser puts the text in.
        if (input.dispatchEvent(event)) setValue(input, value)
    })
}
const blur = async (input: TextField) => {
    await act(async () => {
        input.dispatchEvent(new FocusEvent("focusout", {bubbles: true}))
    })
}
const click = async (element: Element | undefined) => {
    if (!element) throw new Error("nothing to click")
    await act(async () => (element as HTMLElement).click())
}

/** A probe answer that the test settles when it wants. */
const deferredProbe = () => {
    let resolve: (value: unknown) => void = () => undefined
    let signal: AbortSignal | undefined
    probeMutation.mutateAsync.mockImplementationOnce((request: {signal?: AbortSignal}) => {
        signal = request.signal
        return new Promise((done) => {
            resolve = done
        })
    })
    return {
        resolve: async (value: unknown) => {
            await act(async () => resolve(value))
        },
        signal: () => signal,
    }
}

const answer = (status: "valid" | "invalid" | "unknown", models: string[] = []) => ({
    credential: {status, message: "server text"},
    discovery: {status: models.length ? "fetched" : "unsupported", models, model_names: {}},
    fetched_at: new Date().toISOString(),
})

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    saveState = null
    probeMutation.mutateAsync.mockResolvedValue(answer("valid", ["gpt-5.5"]))
    saveConnection.mockResolvedValue("conn-new")
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

describe("the key check", () => {
    it("starts on paste, shows its progress line with Stop, and keeps Save disabled", async () => {
        await render("openai")
        expect(text()).not.toContain("Active models")
        const probe = deferredProbe()

        await paste(field("Paste your OpenAI API key"), "sk-pasted")

        expect(probeMutation.mutateAsync).toHaveBeenCalledWith(
            expect.objectContaining({kind: "openai", provider: {key: "sk-pasted"}}),
        )
        expect(text()).toContain("Checking the key with OpenAI…")
        expect(button("Stop")).toBeDefined()
        expect(canSave()).toBe(false)
        await probe.resolve(answer("valid", ["gpt-5.5", "gpt-5.5-mini", "gpt-4.1"]))
    })

    it("starts when the field loses focus after typing, and not again for the same key", async () => {
        await render("openai")
        const key = field("Paste your OpenAI API key")
        await type(key, "sk-typed")
        expect(probeMutation.mutateAsync).not.toHaveBeenCalled()

        await blur(key)
        expect(probeMutation.mutateAsync).toHaveBeenCalledTimes(1)

        await blur(key)
        expect(probeMutation.mutateAsync).toHaveBeenCalledTimes(1)
    })

    it("starts a moment after the last keystroke while the focus stays in the field", async () => {
        vi.useFakeTimers()
        try {
            await render("openai")
            const key = field("Paste your OpenAI API key")
            await type(key, "sk-typ")
            await act(async () => vi.advanceTimersByTime(500))
            await type(key, "sk-typed")
            await act(async () => vi.advanceTimersByTime(500))
            // Each keystroke starts the wait again.
            expect(probeMutation.mutateAsync).not.toHaveBeenCalled()

            await act(async () => vi.advanceTimersByTime(400))
            expect(probeMutation.mutateAsync).toHaveBeenCalledTimes(1)
            expect(probeMutation.mutateAsync).toHaveBeenCalledWith(
                expect.objectContaining({provider: {key: "sk-typed"}}),
            )
        } finally {
            vi.useRealTimers()
        }
    })

    it("Stop aborts the request, drops its answer and keeps the key", async () => {
        await render("openai")
        const probe = deferredProbe()
        await paste(field("Paste your OpenAI API key"), "sk-pasted")

        await click(button("Stop"))

        expect(probe.signal()?.aborted).toBe(true)
        expect(text()).not.toContain("Checking the key with OpenAI…")
        expect(field("Paste your OpenAI API key").value).toBe("sk-pasted")
        // The answer of the stopped check is ignored even when it still arrives.
        await probe.resolve(answer("valid", ["gpt-5.5"]))
        expect(text()).not.toContain("The key works.")
    })

    it("an edit during a check drops it", async () => {
        await render("openai")
        const probe = deferredProbe()
        const key = field("Paste your OpenAI API key")
        await paste(key, "sk-pasted")

        await type(key, "sk-pasted-and-more")

        expect(probe.signal()?.aborted).toBe(true)
        expect(text()).not.toContain("Checking the key with OpenAI…")
    })
})

describe("the answers", () => {
    it("a working key shows its models with the recommended ones checked, and enables Save", async () => {
        probeMutation.mutateAsync.mockResolvedValueOnce(
            answer("valid", ["gpt-5.5", "gpt-5.5-mini", "gpt-4.1"]),
        )
        await render("openai")
        await paste(field("Paste your OpenAI API key"), "sk-good")

        expect(text()).toContain("The key works. Agenta found 3 models.")
        const checked = [...host.querySelectorAll('[role="checkbox"][aria-checked="true"]')]
        const models = checked.map((box) => box.closest("[data-group-row]")?.textContent)
        expect(models.slice(0, 2)).toEqual(["gpt-5.5Recommended", "gpt-5.5-miniRecommended"])
        expect(canSave()).toBe(true)
    })

    it("Update keeps the form of a new connection: its models, its key line and Save", async () => {
        await render("openai")
        await paste(field("Paste your OpenAI API key"), "sk-good")
        const refresh = deferredProbe()
        // The press takes the focus out of the key field first.
        await blur(field("Paste your OpenAI API key"))
        await click(button("Update"))

        expect(text()).toContain("Updating the list…")
        expect(text()).toContain("gpt-5.5")
        expect(text()).toContain("Harnesses")
        expect(text()).toContain("The key works")
        expect(text()).not.toContain("Checking the key")
        expect(canSave()).toBe(true)

        await refresh.resolve(null)
        expect(text()).toContain("The saved list stays.")
        await blur(field("Paste your OpenAI API key"))
        expect(text()).toContain("gpt-5.5")
        expect(canSave()).toBe(true)
    })

    it("a rejected key says so with Check again, and keeps Save disabled", async () => {
        probeMutation.mutateAsync.mockResolvedValueOnce(answer("invalid"))
        await render("openai")
        await paste(field("Paste your OpenAI API key"), "sk-bad")

        const key = field("Paste your OpenAI API key")
        expect(key.getAttribute("aria-invalid")).toBe("true")
        const why = document.getElementById(key.getAttribute("aria-describedby") ?? "")
        expect(why?.textContent).toBe(
            "OpenAI did not accept this key. Check that you copied all of it.",
        )
        expect(canSave()).toBe(false)

        await click(button("Check again"))
        expect(probeMutation.mutateAsync).toHaveBeenCalledTimes(2)
    })

    it("a key Agenta cannot prove saves untested", async () => {
        probeMutation.mutateAsync.mockResolvedValueOnce(answer("unknown"))
        await render("minimax")
        await paste(field("Paste your MiniMax API key"), "mm-key")

        expect(text()).toContain(
            "Agenta cannot test keys for this provider. The key is saved untested.",
        )
    })
})

describe("the Name field", () => {
    it("is pre-filled with the next free name, and an empty name disables Save", async () => {
        await render("openai", {connections: [openaiConnection()]})
        expect(nameField().value).toBe("OpenAI 2")
        await paste(field("Paste your OpenAI API key"), "sk-good")
        expect(canSave()).toBe(true)

        await type(nameField(), "")

        expect(canSave()).toBe(false)
    })
})

describe("a saved connection", () => {
    it("fetches its list with the stored key when it opens, and does not send the key", async () => {
        await render("openai", {connection: openaiConnection()})

        expect(probeMutation.mutateAsync).toHaveBeenCalledWith(
            expect.objectContaining({secretId: "conn-1", provider: {}}),
        )
        expect(field("Paste a new key to replace sk-••••f2K")).toBeDefined()
        expect(saveState?.dirty).toBe(false)
    })

    it("finishes the list update under StrictMode, which mounts the card twice", async () => {
        await render("openai", {connection: openaiConnection(), strict: true})

        expect(text()).not.toContain("Updating the list…")
        expect(text()).toContain("List updated just now")
    })

    it("says the provider could not be reached and keeps Save enabled", async () => {
        probeMutation.mutateAsync.mockRejectedValueOnce(new Error("network"))
        await render("openai", {connection: openaiConnection()})

        expect(text()).toContain("Agenta could not reach OpenAI. The saved list stays.")
        expect(canSave()).toBe(true)
    })

    it("reports an edit as dirty", async () => {
        await render("openai", {connection: openaiConnection()})
        await type(nameField(), "OpenAI work")
        expect(saveState?.dirty).toBe(true)
    })
})

describe("AWS Bedrock", () => {
    it("asks for a Bedrock API key and a region, and no access keys", async () => {
        probeMutation.mutateAsync.mockResolvedValue(answer("unknown"))
        await render("bedrock")

        expect(host.querySelectorAll('[role="radio"]')).toHaveLength(0)
        expect(inputs().some((input) => input.placeholder === "Enter access key ID")).toBe(false)
        expect(inputs().some((input) => input.placeholder === "Enter secret access key")).toBe(
            false,
        )

        expect(host.querySelector('[role="combobox"]')?.textContent).toContain("us-east-1")
        expect(canSave()).toBe(false)

        await type(field("Paste your Bedrock API key"), "bedrock-key")
        await blur(field("Paste your Bedrock API key"))
        expect(canSave()).toBe(true)
        await act(async () => {
            await saveState?.submit()
        })
        const {draft} = saveConnection.mock.calls[0]?.[0] ?? {}
        expect(draft.credential).toMatchObject({region: "us-east-1", bearerToken: "bedrock-key"})
        // Every harness that reaches Bedrock keeps it: no default narrows it to Pi.
        expect(draft).not.toHaveProperty("harnesses")
    })
})

describe("submit", () => {
    it("resolves true when the connection is stored and false when the save fails", async () => {
        await render("openai")
        await paste(field("Paste your OpenAI API key"), "sk-good")

        let stored: unknown
        await act(async () => {
            stored = await saveState?.submit()
        })
        expect(stored).toBe(true)

        saveConnection.mockRejectedValueOnce(new Error("boom"))
        await act(async () => {
            stored = await saveState?.submit()
        })
        expect(stored).toBe(false)
    })
})

describe("why Save is off", () => {
    it("names one cause at a time: no key, the check, the refused key, no model", async () => {
        await render("openai")
        expect(saveState?.blocked).toBe("Paste a key that works to save.")

        // Typed, before the form checks it by itself.
        await type(field("Paste your OpenAI API key"), "sk-typed")
        expect(saveState?.blocked).toBe("The API key is not checked yet.")

        const probe = deferredProbe()
        await paste(field("Paste your OpenAI API key"), "sk-pasted")
        expect(saveState?.blocked).toBe("The API key is not checked yet.")
        await probe.resolve(answer("invalid"))
        expect(saveState?.blocked).toBe("The key must work before you save.")

        await click(button("Check again"))
        expect(saveState?.blocked).toBeNull()
        await click(host.querySelector('[role="checkbox"][aria-checked="true"]') ?? undefined)
        expect(saveState?.blocked).toBe("Check at least one model.")
    })
})

describe("review fixes", () => {
    it("checks a saved connection again when a field other than the key changes", async () => {
        const azure = {
            id: "conn-az",
            slug: "azure",
            name: "Azure OpenAI",
            kind: "azure",
            title: "Azure OpenAI",
            secretKind: SecretKind.CustomProvider,
            hasStoredCredential: true,
            models: ["gpt-5.5"],
            source: {
                id: "conn-az",
                kind: "azure",
                apiKey: "",
                apiBaseUrl: "https://old.openai.azure.com",
                version: "2024-10-01",
                hasKey: true,
            },
        } as unknown as ProviderConnection
        await render("azure", {connection: azure})
        probeMutation.mutateAsync.mockClear()
        const url = inputs().find((input) => input.value === "https://old.openai.azure.com")
        if (!url) throw new Error("no base URL field")

        await type(url, "https://new.openai.azure.com")
        await blur(url)

        expect(probeMutation.mutateAsync).toHaveBeenCalledWith(
            expect.objectContaining({
                secretId: "conn-az",
                provider: expect.objectContaining({url: "https://new.openai.azure.com"}),
            }),
        )
        expect(canSave()).toBe(true)
    })

    it("a blur after Stop does not start the stopped check again", async () => {
        await render("openai")
        deferredProbe()
        const key = field("Paste your OpenAI API key")
        await paste(key, "sk-pasted")
        await click(button("Stop"))

        await blur(key)

        expect(probeMutation.mutateAsync).toHaveBeenCalledTimes(1)

        await click(button("Check again"))
        expect(probeMutation.mutateAsync).toHaveBeenCalledTimes(2)
    })
})
