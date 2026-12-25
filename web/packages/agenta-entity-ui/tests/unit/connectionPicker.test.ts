/**
 * Unit tests for the connection-first playground picker (`connectionPicker`).
 *
 * The rules these pin down are the ones the design turns on: a row is a CONNECTION (two OpenAI
 * keys are two rows), a connection's models are its saved list or Agenta's defaults, a model+harness
 * pair only exists when the harness can both drive the connection and spell the model, and a pick
 * persists the exact connection slug. Runs under @agenta/entity-ui's own vitest runner.
 */
import {
    buildAgentModelCandidates,
    LlmEndpointProtocol,
    SecretKind,
    SecretManagementPolicy,
    type BuildAgentModelCandidatesArgs,
    type ProviderConnection,
    type SubscriptionPair,
} from "@agenta/entities/secret"
import {describe, expect, it} from "vitest"

import {
    buildConnectionPickerRows as presentConnectionPickerRows,
    connectionModelIds,
    displayedModelRow,
    effectiveHarnesses,
    modelRowKey,
    pickerSelectionFrom,
    selectedModelRowKey,
    selectionFromModelRow,
} from "../../src/DrillInView/SchemaControls/connectionPicker"
import {composeModelValue} from "../../src/DrillInView/SchemaControls/connectionUtils"
import type {HarnessCapabilitiesMap} from "../../src/DrillInView/SchemaControls/connectionUtils"

const CAPABILITIES: HarnessCapabilitiesMap = {
    pi_core: {
        providers: ["openai", "anthropic"],
        deployments: ["direct", "bedrock"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "provider/id",
        models: {
            openai: ["openai/gpt-5.5", "openai/gpt-5.4"],
            anthropic: ["anthropic/claude-fable-5"],
        },
        default_models: {openai: ["openai/gpt-5.5"]},
    },
    claude: {
        providers: ["anthropic"],
        // Mirrors the shipped catalog: Claude Code reaches one family through several hostings.
        deployments: ["direct", "custom", "bedrock", "vertex_ai"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "alias",
        models: {anthropic: ["claude-fable-5", "sonnet"]},
        default_models: {anthropic: ["claude-fable-5"]},
    },
}

const HARNESS_IDS = ["pi_core", "claude"]

type CandidateArgs = Omit<BuildAgentModelCandidatesArgs, "subscriptionPairs"> & {
    subscriptionPairs?: SubscriptionPair[] | null
}

const buildConnectionPickerRows = (args: CandidateArgs) =>
    presentConnectionPickerRows({
        candidates: buildAgentModelCandidates({
            ...args,
            subscriptionPairs: args.subscriptionPairs ?? [],
        }),
        connections: args.connections,
        capabilities: args.capabilities as HarnessCapabilitiesMap,
    })

const standard = (
    id: string,
    kind: string,
    overrides: Partial<ProviderConnection> = {},
): ProviderConnection => ({
    id,
    name: overrides.name ?? kind,
    kind,
    title: kind,
    secretKind: SecretKind.ProviderKey,
    hasStoredCredential: true,
    source: {name: `${kind}_api_key`, title: kind, key: "sk-test"} as ProviderConnection["source"],
    ...overrides,
})

/** A `custom_provider` record — its models come from the endpoint, not from Agenta's catalog. */
const custom = (
    id: string,
    kind: string,
    modelKeys: string[],
    overrides: Partial<ProviderConnection> = {},
): ProviderConnection => ({
    id,
    name: overrides.name ?? `my-${kind}`,
    kind,
    title: kind,
    secretKind: SecretKind.CustomProvider,
    hasStoredCredential: true,
    source: {name: `my-${kind}`, provider: kind, modelKeys} as ProviderConnection["source"],
    ...overrides,
})

describe("effectiveHarnesses", () => {
    it("defaults to every harness that can technically reach the provider", () => {
        expect(effectiveHarnesses(standard("1", "openai"), CAPABILITIES, HARNESS_IDS)).toEqual([
            "pi_core",
        ])
        expect(effectiveHarnesses(standard("2", "anthropic"), CAPABILITIES, HARNESS_IDS)).toEqual([
            "pi_core",
            "claude",
        ])
    })

    it("intersects the saved harness policy with technical reach", () => {
        const connection = standard("3", "anthropic", {harnesses: ["claude"]})
        expect(effectiveHarnesses(connection, CAPABILITIES, HARNESS_IDS)).toEqual(["claude"])
    })

    it("drops a saved harness the provider cannot be reached from", () => {
        const connection = standard("4", "openai", {harnesses: ["claude"]})
        expect(effectiveHarnesses(connection, CAPABILITIES, HARNESS_IDS)).toEqual([])
    })
})

/**
 * #6692: an OpenAI-compatible (`custom`) connection appeared under BOTH Pi and Claude Code, and
 * picking the Claude Code entry committed a revision the server refuses.
 *
 * `custom` is an endpoint address, not a protocol declaration, and Claude Code publishes it among
 * its deployments for its own Anthropic gateway. So consuming the surface was never enough. Each
 * MODEL is admitted on the family its own id names, after its connection's storage namespace is
 * stripped, and falls back to `openai` when it names none. An admitted route carries the provider
 * the SDK needs to resolve it.
 *
 * A saved harness policy skips the family check. It is the one place a user can state what the
 * record cannot, and the only route left for a gateway whose ids name nothing.
 */
describe("an OpenAI-compatible connection under a harness that cannot reach openai", () => {
    // Matched to GET /workflows/catalog/harnesses/ as served on oss.preview: Pi reaches nine
    // families over direct and custom, Claude Code reaches anthropic alone over four surfaces.
    const SHIPPED: HarnessCapabilitiesMap = {
        pi_core: {
            ...CAPABILITIES.pi_core,
            providers: [
                "openai",
                "anthropic",
                "gemini",
                "mistral",
                "groq",
                "minimax",
                "together_ai",
                "openrouter",
                "openai-codex",
            ],
            deployments: ["direct", "custom"],
        },
        claude: {...CAPABILITIES.claude, deployments: ["direct", "custom", "bedrock", "vertex_ai"]},
    }

    /** The (harness, model, provider) tuples the picker would offer, in order. */
    const routes = (connection: ProviderConnection, capabilities = SHIPPED, ids = HARNESS_IDS) =>
        buildAgentModelCandidates({
            connections: [connection],
            capabilities: capabilities as never,
            harnessIds: ids,
            subscriptionPairs: [],
        }).map((candidate) => [candidate.harness, candidate.modelId, candidate.provider])

    it("offers the reported connection under Pi only", () => {
        // The live oss.preview record, with the namespacing the API applies.
        const qaCustom = custom(
            "1",
            "custom",
            ["qa-custom/custom/openai/gpt-4o-mini", "qa-custom/custom/deepseek/deepseek-v4-flash"],
            {name: "qa-custom", slug: "qa-custom"},
        )

        expect(routes(qaCustom)).toEqual([
            ["pi_core", "qa-custom/custom/openai/gpt-4o-mini", null],
            ["pi_core", "qa-custom/custom/deepseek/deepseek-v4-flash", null],
        ])
    })

    it("gives an Anthropic route only the models that name anthropic", () => {
        // A mixed gateway. Claude Code gets the anthropic model and nothing else. Pi keeps all
        // three: OpenAI-compatible is a wire format, not a vendor. Order follows the saved list.
        const mixed = custom(
            "2",
            "custom",
            [
                "gw/custom/openai/gpt-4o-mini",
                "gw/custom/anthropic/claude-fable-5",
                "gw/custom/some-opaque-id",
            ],
            {name: "gw", slug: "gw"},
        )

        expect(routes(mixed)).toEqual([
            ["pi_core", "gw/custom/openai/gpt-4o-mini", null],
            ["pi_core", "gw/custom/anthropic/claude-fable-5", null],
            ["pi_core", "gw/custom/some-opaque-id", null],
            ["claude", "gw/custom/anthropic/claude-fable-5", "anthropic"],
        ])
    })

    it("keeps another vendor's models on the OpenAI-compatible route", () => {
        // An OpenAI-compatible endpoint commonly serves many vendors, and the runner drives them
        // with openai-completions. Dropping these would remove a route that runs today.
        const gateway = custom(
            "9",
            "custom",
            ["gw/custom/mistral/mistral-small-latest", "gw/custom/gemini/gemini-3-flash"],
            {name: "gw", slug: "gw"},
        )

        expect(routes(gateway)).toEqual([
            ["pi_core", "gw/custom/mistral/mistral-small-latest", null],
            ["pi_core", "gw/custom/gemini/gemini-3-flash", null],
        ])
    })

    it("strips the stored namespace even when it is not the record's stable slug", () => {
        // The API namespaces a key with the header NAME; the record's own slug is a different,
        // suffixed string. Matching on the identity would leave the name in the model id.
        const named = custom("10", "custom", ["anthropic/custom/openai/gpt-4o-mini"], {
            name: "anthropic",
            slug: "anthropic-01a082ad18dd",
        })

        expect(routes(named)).toEqual([["pi_core", "anthropic/custom/openai/gpt-4o-mini", null]])
    })

    it("reads the model past its own connection's namespace", () => {
        // The first token is the CONNECTION name and means nothing about the model. A connection
        // named "openai" holding an anthropic model must still reach Claude Code.
        const named = custom("3", "custom", ["openai/custom/anthropic/claude-fable-5"], {
            name: "openai",
            slug: "openai",
        })

        expect(routes(named)).toEqual([
            ["pi_core", "openai/custom/anthropic/claude-fable-5", null],
            ["claude", "openai/custom/anthropic/claude-fable-5", "anthropic"],
        ])
    })

    it("does not let a connection's name lend a model its family", () => {
        const named = custom("4", "custom", ["anthropic/custom/openai/gpt-4o-mini"], {
            name: "anthropic",
            slug: "anthropic",
        })

        expect(routes(named)).toEqual([["pi_core", "anthropic/custom/openai/gpt-4o-mini", null]])
    })

    it("finds the model in a key whose namespace contains a slash", () => {
        // A connection name is free text. Counting segments would leave "team/custom/anthropic" in
        // the model id and hide the Claude route, so the saved model slugs decide instead.
        const named = custom("11", "custom", ["openai/team/custom/anthropic/claude-fable-5"], {
            name: "openai/team",
            slug: "openai-team-01a082ad",
            models: ["anthropic/claude-fable-5"],
        })

        expect(routes(named)).toEqual([
            ["pi_core", "openai/team/custom/anthropic/claude-fable-5", null],
            ["claude", "openai/team/custom/anthropic/claude-fable-5", "anthropic"],
        ])
    })

    it("does not lend a slashed connection name its family either", () => {
        const named = custom("12", "custom", ["anthropic/team/custom/openai/gpt-4o-mini"], {
            name: "anthropic/team",
            slug: "anthropic-team-01a082ad",
            models: ["openai/gpt-4o-mini"],
        })

        expect(routes(named)).toEqual([
            ["pi_core", "anthropic/team/custom/openai/gpt-4o-mini", null],
        ])
    })

    it("keeps another vendor's real id on the OpenAI-compatible route", () => {
        // OpenRouter spells Mistral as "mistralai/...", which the catalog's family vocabulary does
        // not carry. It reads as no family, and the OpenAI-compatible route takes it regardless.
        const gw = custom("5b", "custom", ["gw/custom/mistralai/mistral-small-2603"], {
            name: "gw",
            slug: "gw",
        })

        expect(routes(gw)).toEqual([["pi_core", "gw/custom/mistralai/mistral-small-2603", null]])
    })

    it("picks the longest saved slug, whichever order the list is in", () => {
        // Two slugs where one ends with the other. Matching the shorter one would strip "anthropic/"
        // off the longer key along with the namespace, and the family would be read as none.
        const overlapping = (models: string[]) =>
            custom("14", "custom", ["gw/custom/sonnet", "gw/custom/anthropic/sonnet"], {
                name: "gw",
                slug: "gw",
                models,
            })

        for (const order of [
            ["sonnet", "anthropic/sonnet"],
            ["anthropic/sonnet", "sonnet"],
        ]) {
            expect(routes(overlapping(order))).toEqual([
                ["pi_core", "gw/custom/sonnet", null],
                ["pi_core", "gw/custom/anthropic/sonnet", null],
                ["claude", "gw/custom/anthropic/sonnet", "anthropic"],
            ])
        }
    })

    it("takes a saved harness policy at its word, and writes the provider it needs", () => {
        // The user's tick is a statement about the ENDPOINT, which the record cannot carry, so it
        // skips the family check. A LiteLLM gateway serves OpenAI-named models over the Anthropic
        // Messages endpoint for Claude Code, so the model's vendor is not evidence against it.
        // The written `anthropic` is what makes the SDK resolve the pair Claude Code accepts.
        const gateway = custom(
            "5",
            "custom",
            ["bare-gw/custom/sonnet", "bare-gw/custom/openai/gpt-4o-mini"],
            {name: "bare-gw", slug: "bare-gw", harnesses: ["claude"]},
        )

        expect(routes(gateway)).toEqual([
            ["claude", "bare-gw/custom/sonnet", "anthropic"],
            ["claude", "bare-gw/custom/openai/gpt-4o-mini", "anthropic"],
        ])
    })

    // The cases above are the LEGACY path: a record that declares no protocol, judged model by
    // model. The cases below are the DECLARED path, and they sit here so the two read side by
    // side. A declaration is the operator's own statement about the wire format, so it decides
    // which harnesses the endpoint is offered under and the per-model vendor guess never runs.
    // Codex reaches openai and consumes `custom` here, so the openai side has two harnesses.
    const WITH_CODEX: HarnessCapabilitiesMap = {
        ...SHIPPED,
        codex: {
            providers: ["openai"],
            deployments: ["direct", "custom"],
            connection_modes: ["agenta", "self_managed"],
            model_selection: "provider/id",
            models: {openai: ["gpt-5.5"]},
        },
    }
    const CODEX_IDS = [...HARNESS_IDS, "codex"]

    it("offers a declared anthropic endpoint under Claude Code, and under neither Pi nor Codex", () => {
        // The same key with no declaration is offered under Pi as well, because an OpenAI-compatible
        // route takes every model. The declaration is what removes the routes that cannot run.
        const declared = custom("d1", "custom", ["gw/custom/anthropic/claude-fable-5"], {
            name: "gw",
            slug: "gw",
            protocol: LlmEndpointProtocol.Anthropic,
        })

        expect(routes(declared, WITH_CODEX, CODEX_IDS)).toEqual([
            ["claude", "gw/custom/anthropic/claude-fable-5", "anthropic"],
        ])
    })

    it("keeps a declared openai endpoint on Pi and Codex even when its models are Anthropic-named", () => {
        // The case the legacy vendor guess gets wrong, and the whole point of declaring: a gateway
        // that serves `claude-fable-5` over the OpenAI wire format is not an Anthropic endpoint,
        // so Claude Code must not be offered however the model is spelled.
        const declared = custom("d2", "custom", ["gw/custom/anthropic/claude-fable-5"], {
            name: "gw",
            slug: "gw",
            protocol: LlmEndpointProtocol.Openai,
        })

        expect(routes(declared, WITH_CODEX, CODEX_IDS)).toEqual([
            ["pi_core", "gw/custom/anthropic/claude-fable-5", null],
            ["codex", "gw/custom/anthropic/claude-fable-5", null],
        ])
    })

    it("lets a declared anthropic endpoint hand Claude Code its OpenAI-named models too", () => {
        // A mixed gateway, where the legacy path gives Claude Code the anthropic id alone. The
        // declaration replaces the per-model guess outright rather than filtering after it.
        const mixed = custom(
            "d3",
            "custom",
            ["gw/custom/openai/gpt-4o-mini", "gw/custom/anthropic/claude-fable-5"],
            {name: "gw", slug: "gw", protocol: LlmEndpointProtocol.Anthropic},
        )

        expect(routes(mixed, WITH_CODEX, CODEX_IDS)).toEqual([
            ["claude", "gw/custom/openai/gpt-4o-mini", "anthropic"],
            ["claude", "gw/custom/anthropic/claude-fable-5", "anthropic"],
        ])
    })

    it("reads an empty saved policy as no harness, not as an absent policy", () => {
        const none = custom("6", "custom", ["off/custom/openai/gpt-4o-mini"], {
            name: "off",
            slug: "off",
            harnesses: [],
        })

        expect(routes(none)).toEqual([])
    })

    it("never lets a saved policy beat the hard technical limit", () => {
        // Codex reaches openai but consumes `direct` only, so it cannot speak to a custom endpoint
        // at all. That is a capability, and a tick does not change it.
        const withCodex: HarnessCapabilitiesMap = {
            ...SHIPPED,
            codex: {
                providers: ["openai"],
                deployments: ["direct"],
                connection_modes: ["agenta", "self_managed"],
                model_selection: "provider/id",
                models: {openai: ["gpt-5.5"]},
            },
        }
        const ticked = custom("7", "custom", ["qa/custom/openai/gpt-4o-mini"], {
            name: "qa",
            slug: "qa",
            harnesses: ["codex"],
        })

        expect(routes(ticked, withCodex, [...HARNESS_IDS, "codex"])).toEqual([])
    })

    it("leaves a deployment surface that names no family to the deployment list", () => {
        // Not a blanket rule for credential sets. Bedrock is not the OpenAI-compatible surface, so
        // the deployment list decides alone: Pi does not consume it, Claude Code does.
        const bedrock = custom("8", "bedrock", ["claude-3-sonnet-20240229-v1:0"], {
            name: "aws",
            slug: "aws",
        })

        expect(effectiveHarnesses(bedrock, SHIPPED, HARNESS_IDS)).toEqual(["claude"])
    })
})

describe("connectionModelIds", () => {
    it("uses the saved list when the connection has one", () => {
        const connection = standard("1", "openai", {models: ["gpt-5.4"]})
        expect(connectionModelIds(connection, CAPABILITIES)).toEqual(["gpt-5.4"])
    })

    it("honours an explicitly empty saved list", () => {
        const connection = standard("1", "openai", {models: []})
        expect(connectionModelIds(connection, CAPABILITIES)).toEqual([])
    })

    it("falls back to the provider's default models when none were saved", () => {
        expect(connectionModelIds(standard("1", "openai"), CAPABILITIES)).toEqual(["gpt-5.5"])
    })

    it("falls back to the family's full catalog when the backend publishes no defaults", () => {
        const noDefaults: HarnessCapabilitiesMap = {
            pi_core: {...CAPABILITIES.pi_core, default_models: undefined},
        }
        expect(connectionModelIds(standard("1", "openai"), noDefaults)).toEqual([
            "gpt-5.5",
            "gpt-5.4",
        ])
    })

    it("offers a credential-set connection its own model keys even under a plain family kind", () => {
        // A `custom_provider` saved under "openai" (a second, differently-configured endpoint)
        // serves what ITS endpoint serves. Defaulting to Agenta's openai catalog would offer
        // models this connection has never heard of, so the record's kind decides, not the
        // family's default shape.
        expect(
            connectionModelIds(custom("1", "openai", ["my-gateway/openai/gpt-oss"]), CAPABILITIES),
        ).toEqual(["my-gateway/openai/gpt-oss"])
    })

    it("prefers a credential-set connection's model keys over its bare saved slugs", () => {
        // The row carries both: `models` holds bare slugs (the card's spelling), `modelKeys` the
        // namespaced ids. The SDK matches a custom connection on `model_keys` only, so offering
        // the bare slug persists a value that resolves to no provider settings.
        const connection = custom("1", "openai", ["my-gateway/openai/gpt-oss"], {
            models: ["gpt-oss"],
        })
        expect(connectionModelIds(connection, CAPABILITIES)).toEqual(["my-gateway/openai/gpt-oss"])
    })
})

describe("buildConnectionPickerRows", () => {
    it("gives two OpenAI connections two rows", () => {
        const rows = buildConnectionPickerRows({
            connections: [
                standard("1", "openai", {name: "OpenAI", slug: "openai"}),
                standard("2", "openai", {name: "OpenAI 2", slug: "openai-2"}),
            ],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        }).filter((row) => row.kind === "connection")

        expect(rows.map((row) => row.name)).toEqual(["OpenAI", "OpenAI 2"])
        expect(rows.map((row) => row.key)).toEqual(["1", "2"])
        expect(rows.every((row) => row.iconKey === "openai")).toBe(true)
    })

    it("emits one row per model and harness pair, in the harness's own spelling", () => {
        const rows = buildConnectionPickerRows({
            connections: [
                standard("1", "anthropic", {
                    name: "Anthropic",
                    slug: "anthropic",
                    models: ["claude-fable-5"],
                }),
            ],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })

        expect(rows[0].models.map((model) => [model.harness, model.modelId])).toEqual([
            // Pi prefixes the family, Claude names the bare alias — the same saved model.
            ["pi_core", "anthropic/claude-fable-5"],
            ["claude", "claude-fable-5"],
        ])
        expect(rows[0].models.every((model) => model.slug === "anthropic")).toBe(true)
        expect(rows[0].models.every((model) => model.provider === "anthropic")).toBe(true)
    })

    it("still offers a saved model the harness catalog does not publish", () => {
        // The catalog enumerates what a vendor advertises, not everything it accepts. Dropping the
        // unlisted id silently swallowed models the user had deliberately added.
        const rows = buildConnectionPickerRows({
            connections: [standard("1", "openai", {models: ["gpt-5.5", "not-a-model"]})],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        expect(rows[0].models.map((model) => model.modelId)).toEqual([
            "openai/gpt-5.5",
            "openai/not-a-model",
        ])
    })

    it("spells an uncataloged saved id the harness's own way, prefixing exactly once", () => {
        // The founder's repro: a manually added OpenRouter variant. `:nitro` is a routing suffix no
        // curated catalog enumerates, so the id only ever arrives via the user's saved list.
        const variant = "deepseek/deepseek-v4-flash:nitro"
        const rows = buildConnectionPickerRows({
            connections: [
                standard("1", "openrouter", {
                    name: "OpenRouter",
                    slug: "openrouter",
                    models: [variant],
                }),
            ],
            capabilities: {
                pi_core: {
                    ...CAPABILITIES.pi_core,
                    providers: ["openrouter"],
                    models: {openrouter: ["openrouter/deepseek/deepseek-v4-flash"]},
                    default_models: undefined,
                },
            },
            harnessIds: ["pi_core"],
        })

        // Pi declares `model_selection: "provider/id"`, so the family prefix rides along — the bare
        // id the user typed would not route.
        expect(rows[0].models.map((model) => model.modelId)).toEqual([`openrouter/${variant}`])
        // …but it READS BACK exactly as typed, matching the completion picker. What routes and what
        // the row is called are allowed to differ; a curated row already does this.
        expect(rows[0].models.map((model) => model.label)).toEqual([variant])
        expect(selectionFromModelRow(rows[0].models[0])).toMatchObject({
            modelId: `openrouter/${variant}`,
            provider: "openrouter",
            slug: "openrouter",
            harness: "pi_core",
        })
    })

    it("does not prefix an uncataloged id twice, nor prefix one for an alias harness", () => {
        const saved = ["anthropic/my-fine-tune", "my-other-tune"]
        const rows = buildConnectionPickerRows({
            connections: [standard("1", "anthropic", {slug: "anthropic", models: saved})],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })

        const spellingsFor = (harness: string) =>
            rows[0].models.filter((model) => model.harness === harness).map((m) => m.modelId)
        // Pi prefixes once, whether or not the saved id already carried the family.
        expect(spellingsFor("pi_core")).toEqual([
            "anthropic/my-fine-tune",
            "anthropic/my-other-tune",
        ])
        // Claude names bare aliases; a prefixed id would not resolve there.
        expect(spellingsFor("claude")).toEqual(["my-fine-tune", "my-other-tune"])
    })

    it("keeps the catalog intersection for a connection still on Agenta's defaults", () => {
        // No saved list means every id came FROM the catalog, so there is nothing the catalog
        // cannot spell — and nothing the user asked for that could be swallowed.
        const rows = buildConnectionPickerRows({
            connections: [standard("1", "openai")],
            capabilities: {
                pi_core: {
                    ...CAPABILITIES.pi_core,
                    default_models: {openai: ["openai/gpt-5.5", "openai/ghost-model"]},
                },
            },
            harnessIds: ["pi_core"],
        })
        expect(rows[0].models.map((model) => model.modelId)).toEqual(["openai/gpt-5.5"])
    })

    it("lists a subscription as its own row, with no slug to persist", () => {
        const rows = buildConnectionPickerRows({
            connections: [],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
            subscriptionPairs: [
                {
                    key: "anthropic:claude",
                    provider: "anthropic",
                    name: "Claude",
                    harness: "claude",
                },
            ],
        })

        // The plan's consumer name. Nothing else in the picker carries the plan, so no source line.
        expect(rows.map((row) => [row.name, row.source])).toEqual([["Claude", undefined]])
        expect(rows[0].models.every((model) => model.connectionName === "Claude")).toBe(true)
        const subscription = rows[0]
        expect(subscription.kind).toBe("subscription")
        expect(subscription.iconKey).toBe("anthropic")
        expect(subscription.models.every((model) => model.mode === "self_managed")).toBe(true)
        expect(subscription.models.every((model) => model.slug === null)).toBe(true)
    })

    it("identifies a subscription row by its PLAN, so two harnesses would share one row", () => {
        // The row key is the family, not the harness. That is the whole merge: a second harness
        // reaching the same plan appends its pairs to this row instead of opening a second one.
        const rows = buildConnectionPickerRows({
            connections: [],
            capabilities: {
                ...CAPABILITIES,
                codex: {
                    providers: ["openai"],
                    deployments: ["direct"],
                    connection_modes: ["agenta", "self_managed"],
                    model_selection: "alias",
                    models: {openai: ["gpt-5.6-sol"]},
                },
            },
            harnessIds: [...HARNESS_IDS, "codex"],
            subscriptionPairs: [
                {
                    key: "anthropic:claude",
                    provider: "anthropic",
                    name: "Claude",
                    harness: "claude",
                },
                {
                    key: "openai:codex",
                    provider: "openai",
                    name: "ChatGPT",
                    harness: "codex",
                },
            ],
        })

        expect(rows.map((row) => [row.name, row.key])).toEqual([
            ["Claude", "subscription:anthropic"],
            ["ChatGPT", "subscription:openai"],
        ])
        // Every pair names its family; a self_managed pick without one fails server-side.
        expect(rows.every((row) => row.models.every((model) => model.provider))).toBe(true)
        // One row, one key per pair — `modelRowKey` folds the harness in, so a merged row's
        // options stay distinguishable.
        const keys = rows.flatMap((row) => row.models.map((model) => modelRowKey(row.key, model)))
        expect(new Set(keys).size).toBe(keys.length)
    })

    it("drops subscription rows where no login can be mounted (cloud)", () => {
        const args = {
            connections: [standard("1", "anthropic", {slug: "anthropic"})],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
            subscriptionPairs: [
                {
                    key: "anthropic:claude",
                    provider: "anthropic",
                    name: "Claude",
                    harness: "claude",
                },
            ],
        }

        expect(
            buildConnectionPickerRows({...args, showSubscriptions: false}).every(
                (row) => row.kind === "connection",
            ),
        ).toBe(true)
        // The stored connections are untouched by the gate.
        expect(
            buildConnectionPickerRows({...args, showSubscriptions: false}).map((row) => row.key),
        ).toEqual(["1"])
        expect(buildConnectionPickerRows(args).some((row) => row.kind === "subscription")).toBe(
            true,
        )
    })

    it("hides subscription rows once the runner answered that nothing is ready", () => {
        // The regression this pins: an answered-but-empty status (every harness not_configured)
        // fell through to the static placeholder rows, so a deployment with no mounted login
        // offered "Claude" and "ChatGPT" subscription rows that could never work.
        const args = {
            connections: [standard("1", "anthropic", {slug: "anthropic"})],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        }

        expect(
            buildConnectionPickerRows({...args, subscriptionPairs: []}).some(
                (row) => row.kind === "subscription",
            ),
        ).toBe(false)
        expect(
            buildConnectionPickerRows({...args, subscriptionPairs: null}).some(
                (row) => row.kind === "subscription",
            ),
        ).toBe(false)
    })

    it("offers the same model through a key and a subscription as separate rows", () => {
        const rows = buildConnectionPickerRows({
            connections: [
                standard("1", "anthropic", {
                    slug: "anthropic",
                    models: ["claude-fable-5"],
                    harnesses: ["claude"],
                }),
            ],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
            subscriptionPairs: [
                {
                    key: "anthropic:claude",
                    provider: "anthropic",
                    name: "Claude",
                    harness: "claude",
                },
            ],
        })

        // Reachable twice, and nothing on the row says which is cheaper — the rows are told apart
        // by their connection, not by a cost caption.
        const key = rows.find((row) => row.kind === "connection")!
        const subscription = rows.find((row) => row.kind === "subscription")!
        expect(key.models[0]).toMatchObject({modelId: "claude-fable-5", mode: "agenta"})
        expect(subscription.models.find((model) => model.modelId === "claude-fable-5")!.mode).toBe(
            "self_managed",
        )
    })
})

describe("a mounted subscription beside a hosted one of the same plan", () => {
    // A hosted Claude subscription (a pasted setup-token) runs only on Claude Code. Its candidates
    // are built here by hand, so the test does not depend on which run providers the entity layer
    // maps for it.
    const hostedClaude = (loginState: string): ProviderConnection => ({
        id: "claude-1",
        slug: "claude",
        name: "Claude",
        kind: "anthropic",
        title: "Claude",
        secretKind: "subscription_provider" as SecretKind,
        models: ["sonnet"],
        harnesses: ["claude"],
        hasStoredCredential: true,
        subscription: {provider: "claude", loginState},
        source: {name: "Claude", provider: "claude"} as ProviderConnection["source"],
    })
    const mountedClaude: SubscriptionPair = {
        key: "anthropic:claude",
        provider: "anthropic",
        name: "Claude (set up on the server)",
        harness: "claude",
    }
    const mountedCandidates = buildAgentModelCandidates({
        connections: [],
        capabilities: CAPABILITIES,
        harnessIds: HARNESS_IDS,
        subscriptionPairs: [mountedClaude],
    })
    const hostedCandidate = {
        modelId: "sonnet",
        provider: "anthropic",
        mode: "self_managed" as const,
        slug: "claude",
        harness: "claude",
        source: "subscription" as const,
        connectionKey: "claude-1",
        managed: false,
    }

    it("says where the mounted row comes from, and leaves the hosted row plain", () => {
        const connection = hostedClaude("ready")
        const rows = presentConnectionPickerRows({
            candidates: [hostedCandidate, ...mountedCandidates],
            connections: [connection],
            capabilities: CAPABILITIES,
        })

        expect(rows.map((row) => [row.key, row.name, row.source])).toEqual([
            ["claude-1", "Claude", undefined],
            ["subscription:anthropic", "Claude", "Set up on the server"],
        ])
        const mounted = rows.find((row) => row.key === "subscription:anthropic")!
        expect(
            mounted.models.every(
                (model) => model.connectionName === "Claude (set up on the server)",
            ),
        ).toBe(true)
        expect(rows[0].models[0].connectionName).toBe("Claude")
    })

    it("counts a hosted row that still needs a sign-in, because it is in the picker too", () => {
        const rows = presentConnectionPickerRows({
            candidates: mountedCandidates,
            connections: [hostedClaude("needs_login")],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })

        expect(rows.map((row) => [row.key, row.source, row.disabled])).toEqual([
            ["subscription:anthropic", "Set up on the server", undefined],
            ["claude-1", undefined, true],
        ])
    })

    it("stays plain when the hosted subscription is for another plan", () => {
        const chatgpt: ProviderConnection = {
            ...hostedClaude("needs_login"),
            id: "chatgpt-1",
            kind: "openai",
            harnesses: ["pi_core"],
            subscription: {provider: "chatgpt", loginState: "needs_login"},
        }
        const rows = presentConnectionPickerRows({
            candidates: mountedCandidates,
            connections: [chatgpt],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })

        const mounted = rows.find((row) => row.key === "subscription:anthropic")!
        expect(mounted.source).toBeUndefined()
        expect(mounted.models.every((model) => model.connectionName === "Claude")).toBe(true)
    })
})

describe("selectionFromModelRow", () => {
    it("persists the row's own harness, so picking a model is what sets it", () => {
        const rows = buildConnectionPickerRows({
            connections: [
                standard("1", "anthropic", {slug: "anthropic", models: ["claude-fable-5"]}),
            ],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        const claudeRow = rows[0].models.find((model) => model.harness === "claude")!
        expect(selectionFromModelRow(claudeRow)).toEqual({
            modelId: "claude-fable-5",
            provider: "anthropic",
            mode: "agenta",
            slug: "anthropic",
            namespace: null,
            harness: "claude",
        })
    })
})

describe("selectedModelRowKey", () => {
    const rows = () =>
        buildConnectionPickerRows({
            connections: [
                standard("1", "anthropic", {name: "A", slug: "a", models: ["claude-fable-5"]}),
                standard("2", "anthropic", {name: "B", slug: "b", models: ["claude-fable-5"]}),
            ],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
            subscriptionPairs: [
                {
                    key: "anthropic:claude",
                    provider: "anthropic",
                    name: "Claude",
                    harness: "claude",
                },
            ],
        })

    const rowFor = (key: string | undefined) =>
        rows()
            .flatMap((row) =>
                row.models.map((model) => ({key: modelRowKey(row.key, model), model})),
            )
            .find((entry) => entry.key === key)

    it("marks the row of the exact stored connection AND harness", () => {
        const marked = rowFor(
            selectedModelRowKey(rows(), {
                modelId: "claude-fable-5",
                slug: "b",
                mode: "agenta",
                harness: "claude",
            }),
        )!
        expect(marked.model.slug).toBe("b")
        expect(marked.model.harness).toBe("claude")
    })

    it("keeps one model reachable through two connections distinguishable", () => {
        const keys = rows().flatMap((row) => row.models.map((model) => modelRowKey(row.key, model)))
        expect(new Set(keys).size).toBe(keys.length)
    })

    it("falls back to the same model elsewhere when no connection matches", () => {
        expect(
            selectedModelRowKey(rows(), {
                modelId: "claude-fable-5",
                slug: "since-renamed",
                mode: "agenta",
                harness: "claude",
            }),
        ).toBeDefined()
    })

    it("marks the subscription row for a self-managed pick", () => {
        const marked = rowFor(
            selectedModelRowKey(rows(), {
                modelId: "claude-fable-5",
                slug: null,
                mode: "self_managed",
                harness: "claude",
            }),
        )!
        expect(marked.model.mode).toBe("self_managed")
        expect(marked.model.connectionName).toBe("Claude")
    })

    it("marks nothing when no model is stored", () => {
        expect(
            selectedModelRowKey(rows(), {
                modelId: null,
                slug: null,
                mode: "agenta",
                harness: "claude",
            }),
        ).toBeUndefined()
    })
})

describe("a standard connection's slug", () => {
    it("does not make its model look unreachable", async () => {
        const {harnessAllowsModel} =
            await import("../../src/DrillInView/SchemaControls/connectionUtils")
        // Every pick now persists a slug, including a standard connection's. Only a slug that
        // names a CUSTOM connection restricts the model list to that connection's own models.
        expect(harnessAllowsModel(CAPABILITIES, "claude", "claude-fable-5", [], "anthropic")).toBe(
            true,
        )
        expect(
            harnessAllowsModel(
                CAPABILITIES,
                "claude",
                "claude-fable-5",
                [{name: "my-bedrock", provider: "bedrock", models: ["other-model"]}],
                "my-bedrock",
            ),
        ).toBe(false)
    })
})

describe("pickerSelectionFrom", () => {
    it("reads the connection, mode and harness off the picked option", () => {
        expect(
            pickerSelectionFrom("openai/gpt-5.5", {
                connectionSlug: "openai-2",
                connectionMode: "agenta",
                harness: "pi_core",
                provider: "openai",
            }),
        ).toEqual({
            modelId: "openai/gpt-5.5",
            provider: "openai",
            mode: "agenta",
            slug: "openai-2",
            namespace: null,
            harness: "pi_core",
        })
    })

    it("keeps the slug on a hosted subscription pick", () => {
        // A hosted subscription IS a stored record, and the slug is what names its sign-in.
        // Dropping it here sent the run to whatever login the deployment happened to mount.
        expect(
            pickerSelectionFrom("gpt-5.6-sol", {
                connectionSlug: "chatgpt",
                connectionMode: "self_managed",
                harness: "pi_core",
            }),
        ).toMatchObject({mode: "self_managed", slug: "chatgpt"})
    })

    it("leaves a mounted subscription pick slugless, because it names no record", () => {
        expect(
            pickerSelectionFrom("claude-fable-5", {
                connectionMode: "self_managed",
                harness: "claude",
            }),
        ).toMatchObject({mode: "self_managed", slug: null})
    })

    it("resolves an option with no metadata to the project-default connection", () => {
        expect(pickerSelectionFrom("gpt-5.5")).toEqual({
            modelId: "gpt-5.5",
            provider: null,
            mode: "agenta",
            slug: null,
            namespace: null,
            harness: null,
        })
    })
})

describe("a built-in pick beside a custom endpoint of the same slug", () => {
    it("keeps the namespace through the option metadata", () => {
        expect(
            pickerSelectionFrom("gpt-5.5", {
                connectionSlug: "agenta",
                connectionNamespace: "builtin",
                connectionMode: "agenta",
                harness: "pi_core",
                provider: "openai",
            }),
        ).toMatchObject({slug: "agenta", namespace: "builtin"})
    })

    it("marks the row the namespace names, not the first row with the slug", () => {
        const model = (namespace: "builtin" | null) => ({
            modelId: "gpt-5.5",
            label: "GPT-5.5",
            harness: "pi_core",
            harnessLabel: "Pi",
            mode: "agenta" as const,
            slug: "agenta",
            namespace,
            provider: "openai",
            connectionKey: namespace ? "builtin:agenta" : "custom-1",
            connectionName: "agenta",
        })
        const rows = [
            {
                key: "custom-1",
                name: "agenta",
                iconKey: "openai",
                kind: "connection" as const,
                models: [model(null)],
            },
            {
                key: "builtin:agenta",
                name: "Built-in: agenta",
                iconKey: "agenta",
                kind: "connection" as const,
                models: [model("builtin")],
            },
        ]
        const current = {
            modelId: "gpt-5.5",
            slug: "agenta",
            mode: "agenta" as const,
            harness: "pi_core",
        }

        expect(selectedModelRowKey(rows, {...current, namespace: "builtin"})).toBe(
            "builtin:agenta:pi_core:gpt-5.5",
        )
        expect(selectedModelRowKey(rows, {...current, namespace: null})).toBe(
            "custom-1:pi_core:gpt-5.5",
        )
    })
})

describe("the persisted ModelRef", () => {
    const persist = (metadata: Record<string, unknown> | undefined, existing?: unknown) => {
        const selection = pickerSelectionFrom("openai/gpt-5.5", metadata)
        return composeModelValue({
            modelId: selection.modelId,
            provider: selection.provider,
            mode: selection.mode,
            slug: selection.slug,
            existing,
        })
    }

    it("writes the exact connection slug beside the model and provider", () => {
        expect(
            persist({connectionSlug: "openai-2", connectionMode: "agenta", provider: "openai"}),
        ).toEqual({
            model: "openai/gpt-5.5",
            provider: "openai",
            connection: {mode: "agenta", slug: "openai-2"},
        })
    })

    it("clears a stale slug when the new pick carries none", () => {
        const existing = {
            model: "anthropic/claude-fable-5",
            provider: "anthropic",
            connection: {mode: "agenta", slug: "anthropic-prod"},
        }
        expect(persist({connectionMode: "agenta", provider: "openai"}, existing)).toEqual({
            model: "openai/gpt-5.5",
            provider: "openai",
        })
    })

    it("keeps extra ModelRef keys through a pick", () => {
        const existing = {model: "gpt-5.4", params: {reasoning_effort: "high"}}
        expect(
            persist(
                {connectionSlug: "openai", connectionMode: "agenta", provider: "openai"},
                existing,
            ),
        ).toMatchObject({params: {reasoning_effort: "high"}})
    })
})

/**
 * A deployment-hosted connection (bedrock/azure/vertex_ai/custom) names no provider family in its
 * kind, and its model ids often name only the model. Picking one used to leave the OUTGOING model's
 * family in place, so the run was submitted as (openrouter, bedrock) and the server rejected it:
 * "provider 'openrouter' is not supported by harness 'claude'". The family now comes from the pick.
 */
describe("a deployment-hosted connection's provider family", () => {
    /** Bedrock through Claude Code: the kind names the hosting, not the family. */
    const bedrock = custom("1", "bedrock", ["us.anthropic.claude-3-sonnet-20240229-v1:0"], {
        name: "aws-bedrock-52e8f59f0d07",
        slug: "aws-bedrock-52e8f59f0d07",
        harnesses: ["claude"],
    })

    const bedrockRow = () => {
        const rows = buildConnectionPickerRows({
            connections: [bedrock],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        return rows.find((row) => row.key === "1")!.models[0]
    }

    it("resolves to the family the driving harness reaches, not the deployment kind", () => {
        // "bedrock" is a hosting mechanism; Claude Code reaches exactly one family, so there is
        // nothing to guess. The server accepts claude + anthropic + bedrock.
        expect(selectionFromModelRow(bedrockRow())).toEqual({
            modelId: "us.anthropic.claude-3-sonnet-20240229-v1:0",
            provider: "anthropic",
            mode: "agenta",
            slug: "aws-bedrock-52e8f59f0d07",
            namespace: null,
            harness: "claude",
        })
    })

    it("never carries the previously selected model's family into the pick", () => {
        // The founder's repro: an OpenRouter model was selected, then the Bedrock row was picked.
        const previous = {
            model: "openrouter/some-model",
            provider: "openrouter",
            connection: {mode: "agenta", slug: "my-openrouter"},
        }
        const selection = selectionFromModelRow(bedrockRow())
        expect(
            composeModelValue({
                modelId: selection.modelId,
                provider: selection.provider,
                mode: selection.mode,
                slug: selection.slug,
                existing: previous,
            }),
        ).toEqual({
            model: "us.anthropic.claude-3-sonnet-20240229-v1:0",
            provider: "anthropic",
            connection: {mode: "agenta", slug: "aws-bedrock-52e8f59f0d07"},
        })
    })

    it("writes no provider at all rather than a stale one when the family is undecidable", () => {
        // Pi reaches several families: nothing resolves the vendor of an opaque id on a
        // deployment kind, so the field is omitted and the vault record speaks for itself.
        const piAzure = custom("3", "azure", ["some-opaque-id"], {
            name: "azure-pi",
            slug: "azure-pi",
            harnesses: ["pi_core"],
        })
        const rows = buildConnectionPickerRows({
            connections: [piAzure],
            capabilities: {
                ...CAPABILITIES,
                pi_core: {...CAPABILITIES.pi_core, deployments: ["direct", "azure"]},
            },
            harnessIds: HARNESS_IDS,
        })
        const selection = selectionFromModelRow(rows.find((row) => row.key === "3")!.models[0])
        expect(selection.provider).toBeNull()
        expect(
            composeModelValue({
                modelId: selection.modelId,
                provider: selection.provider,
                mode: selection.mode,
                slug: selection.slug,
                existing: {model: "openrouter/some-model", provider: "openrouter"},
            }),
        ).not.toHaveProperty("provider")
    })

    it("offers no agent a Bedrock id that is not a Claude inference profile", () => {
        // The LLM gateway serves agents only Claude inference profiles on Bedrock; an opaque id
        // stays on the connection for classic prompts.
        const piBedrock = custom("2", "bedrock", ["some-opaque-id"], {
            name: "bedrock-pi",
            slug: "bedrock-pi",
            harnesses: ["pi_core"],
        })
        const rows = buildConnectionPickerRows({
            connections: [piBedrock],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        expect(rows.find((row) => row.key === "2")?.models ?? []).toEqual([])
    })
})

describe("buildConnectionPickerRows: a provisioned connection wears Agenta's mark", () => {
    // The deployment behind a provisioned connection is an implementation detail of the offer, so
    // its vendor mark would credit a vendor the user never chose. The row's NAME is untouched:
    // what the connection is called stays the record's to decide.
    const args = (connection: ProviderConnection) => ({
        connections: [connection],
        capabilities: CAPABILITIES,
        harnessIds: HARNESS_IDS,
        showSubscriptions: false,
    })

    it("keys the icon on the manager-only policy, not on the deployment kind", () => {
        const managed = custom("m1", "bedrock", ["Agenta/bedrock/us.anthropic.claude-fable-5"], {
            name: "Agenta",
            managementPolicy: SecretManagementPolicy.ManagerOnly,
        })
        const [row] = buildConnectionPickerRows(args(managed))
        expect(row.iconKey).toBe("agenta")
        expect(row.name).toBe("Agenta")
    })

    it("leaves an ordinary custom connection on its own provider mark", () => {
        const own = custom("c1", "bedrock", ["my-bedrock/bedrock/us.anthropic.claude-fable-5"])
        const [row] = buildConnectionPickerRows(args(own))
        expect(row.iconKey).toBe("bedrock")
    })
})

describe("displayedModelRow", () => {
    // What production agents saved on the seeded "Agenta" connection before the transfer job
    // retired it. The gateway runs them on `builtin/agenta`; the picker shows that row.
    const saved = {
        modelId: "Agenta/custom/vertex_ai/gemini-3.7-flash",
        slug: "starter-credits",
        mode: "agenta" as const,
        harness: "pi_core",
    }
    const rows = (connections: ProviderConnection[] = []) =>
        buildConnectionPickerRows({
            connections,
            capabilities: {
                ...CAPABILITIES,
                pi_core: {...CAPABILITIES.pi_core, deployments: ["direct", "custom"]},
            },
            harnessIds: HARNESS_IDS,
            showSubscriptions: false,
            builtinEndpoints: [
                {
                    slug: "agenta",
                    models: ["google/gemini-3.7-flash", "google/gemini-3.8-flash"],
                    deploymentKind: "vertex_ai",
                },
            ],
        })

    it("shows a retired starter-credits model as the built-in model it runs on", () => {
        const shown = displayedModelRow(rows(), saved, [])

        expect(shown.modelId).toBe("google/gemini-3.7-flash")
        expect(shown.key).toBe("builtin:agenta:pi_core:google/gemini-3.7-flash")
    })

    it("keeps the stored id while the vault still holds a starter-credits connection", () => {
        const shown = displayedModelRow(rows(), saved, ["openai", "starter-credits"])

        expect(shown).toEqual({key: undefined, modelId: saved.modelId})
    })

    it("shows the built-in row even when another connection offers the same stored id", () => {
        const other = custom("9", "custom", [saved.modelId], {slug: "my-vertex"})
        const withOther = rows([other])
        // The fallback alone would light up the other connection's row.
        expect(selectedModelRowKey(withOther, saved)).toBe(`9:pi_core:${saved.modelId}`)

        const shown = displayedModelRow(withOther, saved, ["my-vertex"])

        expect(shown.key).toBe("builtin:agenta:pi_core:google/gemini-3.7-flash")
    })

    it.each([
        ["another slug", {slug: "acme"}],
        ["an explicit standard namespace", {namespace: "standard" as const}],
        ["a self-managed pick", {mode: "self_managed" as const}],
    ])("keeps %s as the stored id", (_label, change) => {
        const shown = displayedModelRow(rows(), {...saved, ...change}, [])

        expect(shown).toEqual({key: undefined, modelId: saved.modelId})
    })

    it("never shows another connection's copy of the built-in model", () => {
        const withoutBuiltin = presentConnectionPickerRows({
            candidates: buildAgentModelCandidates({
                connections: [custom("9", "openai", ["google/gemini-3.7-flash"])],
                capabilities: {
                    ...CAPABILITIES,
                    pi_core: {...CAPABILITIES.pi_core, deployments: ["direct", "custom"]},
                },
                harnessIds: HARNESS_IDS,
                showSubscriptions: false,
                subscriptionPairs: [],
            }),
            connections: [custom("9", "openai", ["google/gemini-3.7-flash"])],
            capabilities: CAPABILITIES,
        })

        expect(displayedModelRow(withoutBuiltin, saved, [])).toEqual({
            key: undefined,
            modelId: saved.modelId,
        })
    })
})

describe("organization connections in the picker", () => {
    const projectKey = standard("project-openai", "openai", {slug: "openai-project"})
    const organizationKey = standard("org-openai", "openai", {
        slug: "openai-org",
        name: "OpenAI (Organization)",
        scope: "organization",
    })

    it("lists the project's connections first, then the organization's, marked as such", () => {
        const rows = buildConnectionPickerRows({
            connections: [organizationKey, projectKey],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })

        expect(rows.map((row) => [row.key, !!row.organization])).toEqual([
            ["project-openai", false],
            ["org-openai", true],
        ])
        const organizationModel = rows[1].models[0]
        expect(organizationModel.slug).toBe("openai-org")
        expect(organizationModel.namespace).toBe("organization")
    })

    it("saves the exact organization connection a pick names", () => {
        const [row] = buildConnectionPickerRows({
            connections: [organizationKey],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        const selection = selectionFromModelRow(row.models[0])
        const llm = composeModelValue({
            modelId: selection.modelId,
            provider: selection.provider,
            mode: selection.mode,
            slug: selection.slug,
            namespace: selection.namespace,
            existing: undefined,
        })

        expect(llm.connection).toEqual({
            mode: "agenta",
            slug: "openai-org",
            scope: "organization",
            namespace: "organization",
        })
    })

    it("keeps the organization namespace of a self_managed pick", () => {
        expect(
            pickerSelectionFrom("gpt-5.5", {
                connectionMode: "self_managed",
                connectionSlug: "chatgpt",
                connectionNamespace: "organization",
                harness: "pi_core",
            }).namespace,
        ).toBe("organization")
        expect(
            pickerSelectionFrom("gpt-5.5", {
                connectionMode: "self_managed",
                connectionSlug: "chatgpt",
                connectionNamespace: "custom",
                harness: "pi_core",
            }).namespace,
        ).toBeNull()
    })
})

describe("a stored organization connection that is gone", () => {
    it("marks no other connection that offers the same model", () => {
        const rows = buildConnectionPickerRows({
            connections: [standard("project-openai", "openai", {slug: "openai-project"})],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        const model = rows[0].models[0]
        expect(
            selectedModelRowKey(rows, {
                modelId: model.modelId,
                slug: "openai-org-gone",
                namespace: "organization",
                mode: "agenta",
                harness: model.harness,
            }),
        ).toBeUndefined()
        // A project slug that is gone still falls back as before.
        expect(
            selectedModelRowKey(rows, {
                modelId: model.modelId,
                slug: "gone",
                namespace: null,
                mode: "agenta",
                harness: model.harness,
            }),
        ).toBe(modelRowKey(rows[0].key, model))
    })

    it("shows no row and no model for it in the menu", () => {
        const rows = buildConnectionPickerRows({
            connections: [standard("project-openai", "openai", {slug: "openai-project"})],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        const model = rows[0].models[0]
        expect(
            displayedModelRow(
                rows,
                {
                    modelId: model.modelId,
                    slug: "openai-org-gone",
                    namespace: "organization",
                    mode: "agenta",
                    harness: model.harness,
                },
                ["openai-project"],
            ),
        ).toEqual({key: undefined, modelId: null})
    })

    it("never lights an organization row for a project connection that is gone", () => {
        const rows = buildConnectionPickerRows({
            connections: [
                standard("org-openai", "openai", {slug: "openai-org", scope: "organization"}),
            ],
            capabilities: CAPABILITIES,
            harnessIds: HARNESS_IDS,
        })
        const model = rows[0].models[0]
        expect(
            displayedModelRow(
                rows,
                {
                    modelId: model.modelId,
                    slug: "openai-project-gone",
                    namespace: null,
                    mode: "agenta",
                    harness: model.harness,
                },
                [],
            ),
        ).toEqual({key: undefined, modelId: null})
    })
})

describe("a saved model id without its provider prefix", () => {
    const projectKey = standard("project-openai", "openai", {slug: "openai-project"})
    const organizationKey = standard("org-openai", "openai", {
        slug: "openai-org",
        scope: "organization",
    })
    const rows = buildConnectionPickerRows({
        connections: [projectKey, organizationKey],
        capabilities: CAPABILITIES,
        harnessIds: HARNESS_IDS,
    })
    const rowModel = (key: string) => {
        const row = rows.find((r) => r.key === key)!
        const model = row.models.find(
            (m) => m.harness === "pi_core" && m.modelId === "openai/gpt-5.5",
        )!
        return modelRowKey(row.key, model)
    }

    it("marks the organization connection it names", () => {
        expect(
            displayedModelRow(
                rows,
                {
                    modelId: "gpt-5.5",
                    slug: "openai-org",
                    namespace: "organization",
                    mode: "agenta",
                    harness: "pi_core",
                },
                ["openai-project"],
            ).key,
        ).toBe(rowModel("org-openai"))
    })

    it("marks the project connection it names", () => {
        expect(
            displayedModelRow(
                rows,
                {
                    modelId: "gpt-5.5",
                    slug: "openai-project",
                    namespace: null,
                    mode: "agenta",
                    harness: "pi_core",
                },
                ["openai-project"],
            ).key,
        ).toBe(rowModel("project-openai"))
    })
})
