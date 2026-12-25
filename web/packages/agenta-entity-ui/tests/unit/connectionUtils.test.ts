/**
 * Unit tests for the pure ModelRef <-> form helpers and the harness-filtered picker helpers in
 * connectionUtils.
 *
 * These back the agent config's unified provider + model + connection picker (agent-model-picker).
 * The model is ALWAYS a structured ModelRef (never a bare string); the picker filters to what the
 * selected harness publishes on `/inspect` meta.harness_capabilities. The helpers are extracted so
 * the round-trip and the option-building are testable without a React harness. Runs under
 * @agenta/entity-ui's own vitest runner.
 */
import {describe, expect, it} from "vitest"

import {
    allowedConnectionModes,
    composeModelValue,
    connectionFromConfig,
    bareConnectionModelId,
    harnessSupportsUserMcp,
    isDeploymentProviderKind,
    modelIdFromConfig,
    modelDisplayName,
    modelIconProvider,
    modelLabel,
    modelSummary,
    providerForModel,
    vaultPickedProviderFamily,
    type HarnessCapabilitiesMap,
} from "../../src/DrillInView/SchemaControls/connectionUtils"

// An inspect-shaped capability map (the `/inspect` meta.harness_capabilities payload).
const CAPABILITIES: HarnessCapabilitiesMap = {
    pi_core: {
        providers: ["openai", "anthropic", "gemini"],
        deployments: ["direct"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "provider/id",
        models: {
            openai: ["gpt-5.5", "gpt-5.4"],
            anthropic: ["anthropic/claude-opus-4-7"],
            gemini: ["gemini/gemini-2.5-pro"],
        },
        // The shipped catalog publishes user MCP servers for Pi too: the Agenta Pi extension is
        // Pi's MCP client and consumes registered gateway routes.
        mcp: {
            user_servers: {
                connection_types: ["http"],
                credentials: ["none", "header_secret_refs"],
            },
        },
    },
    claude: {
        providers: ["anthropic"],
        deployments: ["direct", "custom", "bedrock"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "alias",
        models: {anthropic: ["opus", "sonnet", "opus[1m]"]},
        mcp: {
            user_servers: {
                connection_types: ["http"],
                credentials: ["none", "header_secret_refs"],
            },
        },
    },
    // A Pi-family harness that consumes the OpenAI-compatible `custom` deployment AND reaches the
    // openai provider family — the one combination an OpenAI-compatible connection may surface for.
    pi_openai_compat: {
        providers: ["openai"],
        deployments: ["direct", "custom"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "provider/id",
        models: {openai: ["gpt-5.5"]},
    },
}

describe("connectionUtils: modelIdFromConfig", () => {
    it("reads .model from a structured ModelRef", () => {
        expect(modelIdFromConfig({model: "gpt-5.5", provider: "openai"})).toBe("gpt-5.5")
    })

    it("still reads a legacy bare-string model", () => {
        expect(modelIdFromConfig("gpt-5.5")).toBe("gpt-5.5")
    })

    it("returns null for absent or malformed values", () => {
        expect(modelIdFromConfig(null)).toBeNull()
        expect(modelIdFromConfig(undefined)).toBeNull()
        expect(modelIdFromConfig({provider: "openai"})).toBeNull()
        expect(modelIdFromConfig(42)).toBeNull()
    })
})

describe("connectionUtils: connectionFromConfig", () => {
    it("reads provider and connection from a ModelRef", () => {
        expect(
            connectionFromConfig({
                model: "gpt-5.5",
                provider: "openai",
                connection: {mode: "agenta", slug: "openai-prod"},
            }),
        ).toEqual({
            provider: "openai",
            mode: "agenta",
            slug: "openai-prod",
            namespace: null,
            scope: null,
        })
    })

    it("defaults the mode to agenta when the connection block is absent or unknown", () => {
        expect(connectionFromConfig({model: "gpt-5.5"}).mode).toBe("agenta")
        expect(connectionFromConfig({model: "gpt-5.5", connection: {mode: "default"}}).mode).toBe(
            "agenta",
        )
        expect(connectionFromConfig({model: "gpt-5.5", connection: {mode: "bogus"}}).mode).toBe(
            "agenta",
        )
    })

    it("reads a legacy bare string as the default connection with no provider", () => {
        expect(connectionFromConfig("gpt-5.5")).toEqual({
            provider: null,
            mode: "agenta",
            slug: null,
            namespace: null,
            scope: null,
        })
    })
})

describe("connectionUtils: composeModelValue (always a ModelRef)", () => {
    it("round-trips an organization subscription login with its scope", () => {
        const stored = {
            provider: "openai-codex",
            model: "gpt-5.5",
            connection: {
                mode: "self_managed",
                slug: "chatgpt",
                scope: "organization",
                namespace: "organization",
            },
        }
        const fields = connectionFromConfig(stored)
        expect(
            composeModelValue({
                modelId: "gpt-5.5",
                provider: fields.provider,
                mode: fields.mode,
                slug: fields.slug,
                namespace: fields.namespace,
                scope: fields.scope,
                existing: stored,
            }),
        ).toEqual(stored)
    })

    it("writes a built-in pick's namespace beside its slug, and only there", () => {
        const compose = (mode: "agenta" | "self_managed", slug: string | null) =>
            composeModelValue({
                modelId: "gpt-5.5",
                provider: "openai",
                mode,
                slug,
                namespace: "builtin",
            })
        expect(compose("agenta", "agenta").connection).toEqual({
            mode: "agenta",
            slug: "agenta",
            namespace: "builtin",
        })
        expect(compose("agenta", null).connection).toBeUndefined()
        expect(compose("self_managed", "chatgpt").connection).toEqual({
            mode: "self_managed",
            slug: "chatgpt",
        })
    })

    it("returns a structured object even for the default connection (no bare string)", () => {
        expect(
            composeModelValue({modelId: "gpt-5.5", provider: "openai", mode: "agenta", slug: null}),
        ).toEqual({model: "gpt-5.5", provider: "openai"})
    })

    it("writes an organization pick with its scope and the organization namespace", () => {
        expect(
            composeModelValue({
                modelId: "gpt-5.5",
                provider: "openai",
                mode: "agenta",
                slug: "openai-company",
                scope: "organization",
            }).connection,
        ).toEqual({
            mode: "agenta",
            slug: "openai-company",
            scope: "organization",
            namespace: "organization",
        })
    })

    it("includes the agenta connection with its slug", () => {
        expect(
            composeModelValue({
                modelId: "gpt-5.5",
                provider: "openai",
                mode: "agenta",
                slug: "openai-prod",
            }),
        ).toEqual({
            model: "gpt-5.5",
            provider: "openai",
            connection: {mode: "agenta", slug: "openai-prod"},
        })
    })

    it("writes no slug for a self_managed run that names no record", () => {
        expect(
            composeModelValue({
                modelId: "opus",
                provider: "anthropic",
                mode: "self_managed",
                slug: null,
            }),
        ).toEqual({model: "opus", provider: "anthropic", connection: {mode: "self_managed"}})
    })

    it("writes the slug for a hosted subscription, which is self_managed AND a record", () => {
        // The resolver selects the stored sign-in by this slug. Without it the run falls back to
        // whatever login the deployment mounted, which on cloud is none.
        expect(
            composeModelValue({
                modelId: "gpt-5.6-sol",
                provider: "openai-codex",
                mode: "self_managed",
                slug: "chatgpt",
            }),
        ).toEqual({
            model: "gpt-5.6-sol",
            provider: "openai-codex",
            connection: {mode: "self_managed", slug: "chatgpt"},
        })
    })

    it("round-trips a structured object through the helpers", () => {
        const value = {
            model: "gpt-5.5",
            provider: "openai",
            connection: {mode: "agenta", slug: "openai-prod"},
        }
        const fields = connectionFromConfig(value)
        const round = composeModelValue({modelId: modelIdFromConfig(value), ...fields})
        expect(round).toEqual(value)
    })

    it("preserves extra ModelRef keys (params) and provider on a form edit", () => {
        const existing = {
            model: "gpt-5.5",
            provider: "openai",
            params: {reasoning_effort: "high"},
            connection: {mode: "agenta", slug: "openai-prod"},
        }
        const fields = connectionFromConfig(existing)
        const round = composeModelValue({modelId: "gpt-5.6", ...fields, existing})
        expect(round).toEqual({
            params: {reasoning_effort: "high"},
            model: "gpt-5.6",
            provider: "openai",
            connection: {mode: "agenta", slug: "openai-prod"},
        })
    })
})

describe("connectionUtils: capability gating (inspect-fed)", () => {
    it("shows external MCP authoring only when the harness publishes it", () => {
        expect(harnessSupportsUserMcp(CAPABILITIES, "claude")).toBe(true)
        expect(harnessSupportsUserMcp(CAPABILITIES, "pi_core")).toBe(true)
        // A harness that publishes no `mcp` block at all still hides the section.
        expect(harnessSupportsUserMcp(CAPABILITIES, "pi_openai_compat")).toBe(false)
        expect(harnessSupportsUserMcp(null, "claude")).toBe(false)
    })
})

describe("connectionUtils: harness-filtered model picker", () => {
    it("reads the modes from the passed-in capability map", () => {
        expect(allowedConnectionModes(CAPABILITIES, "pi_core")).toEqual(["agenta", "self_managed"])
    })

    it("is permissive when the map or harness is missing", () => {
        expect(allowedConnectionModes(undefined, "pi_core")).toEqual(["agenta", "self_managed"])
    })

    it("derives the provider from the picked model (sets both provider and model)", () => {
        expect(providerForModel(CAPABILITIES, "pi_core", "gpt-5.5")).toBe("openai")
        expect(providerForModel(CAPABILITIES, "pi_core", "gemini/gemini-2.5-pro")).toBe("gemini")
        // Claude alias derives anthropic.
        expect(providerForModel(CAPABILITIES, "claude", "opus")).toBe("anthropic")
        // A stale id under the wrong harness derives nothing.
        expect(providerForModel(CAPABILITIES, "claude", "gpt-5.5")).toBeNull()
    })
})

describe("connectionUtils: model_catalog is preferred when published", () => {
    // A capability map that carries the curated catalog alongside the ids-only models map.
    const WITH_CATALOG: HarnessCapabilitiesMap = {
        pi_core: {
            providers: ["openai", "anthropic"],
            deployments: ["direct"],
            connection_modes: ["agenta", "self_managed"],
            model_selection: "provider/id",
            models: {
                openai: ["gpt-5.5"],
                anthropic: ["anthropic/claude-opus-4-7"],
                gemini: ["gemini/gemini-3.6-flash"],
            },
            model_catalog: [
                // The shape the seeded connection's model needs to carry to read as a name. The
                // backend publishes this catalog (SDK `capabilities.py`); the frontend only
                // displays it, so this entry is what the display path is pinned against.
                {
                    id: "gemini/gemini-3.6-flash",
                    provider: "gemini",
                    source: "pi_generated",
                    name: "Gemini 3.6 Flash",
                },
                {
                    id: "openai/gpt-5.5",
                    provider: "openai",
                    source: "pi_generated",
                    name: "GPT-5.5",
                    pricing: {input_per_mtok: 5, output_per_mtok: 30, currency: "USD"},
                    description: "OpenAI's flagship general model.",
                },
                {
                    id: "anthropic/claude-fable-5",
                    provider: "anthropic",
                    source: "pi_generated",
                    name: "Claude Fable 5",
                    label: "Fable",
                    tagline: "Most capable",
                    pricing: {input_per_mtok: 10, output_per_mtok: 50, currency: "USD"},
                    description: "Anthropic's most capable model.",
                    ratings: {cost: 1, intelligence: 5, speed: 2},
                },
            ],
        },
    }

    it("resolves the provider from the catalog id, else from the models map", () => {
        expect(providerForModel(WITH_CATALOG, "pi_core", "anthropic/claude-fable-5")).toBe(
            "anthropic",
        )
        expect(providerForModel(WITH_CATALOG, "pi_core", "anthropic/claude-opus-4-7")).toBe(
            "anthropic",
        )
    })

    describe("modelLabel", () => {
        it("names a BARE stored id from a family-prefixed catalog entry", () => {
            // The pill's bug: Pi publishes `anthropic/claude-fable-5`, the config stores the bare
            // id, and an exact compare missed — so the pill read the raw id instead of "Fable".
            expect(modelLabel(WITH_CATALOG, "pi_core", "claude-fable-5")).toBe("Fable")
        })

        it("still names the id spelled exactly as the catalog lists it", () => {
            expect(modelLabel(WITH_CATALOG, "pi_core", "anthropic/claude-fable-5")).toBe("Fable")
        })

        it("falls back to `name` when the entry curates no label", () => {
            expect(modelLabel(WITH_CATALOG, "pi_core", "gpt-5.5")).toBe("GPT-5.5")
            expect(modelLabel(WITH_CATALOG, "pi_core", "openai/gpt-5.5")).toBe("GPT-5.5")
        })

        it("names nothing for a model the catalog does not carry", () => {
            // The uncataloged case the picker labels with the user's own saved spelling.
            expect(modelLabel(WITH_CATALOG, "pi_core", "deepseek/deepseek-v4:nitro")).toBeNull()
            expect(modelLabel(WITH_CATALOG, "pi_core", null)).toBeNull()
        })
    })

    describe("modelSummary", () => {
        it("gives the catalog's tagline and description for the stored or bare id", () => {
            expect(modelSummary(WITH_CATALOG, "pi_core", "claude-fable-5")).toEqual({
                tagline: "Most capable",
                description: "Anthropic's most capable model.",
            })
            // No curated tagline: one is written from the facts.
            expect(modelSummary(WITH_CATALOG, "pi_core", "openai/gpt-5.5")).toEqual({
                tagline: "Everyday text, premium price",
                description: "OpenAI's flagship general model.",
            })
        })

        it("gives nothing when the model is not listed", () => {
            expect(modelSummary(WITH_CATALOG, "pi_core", "deepseek/deepseek-v4")).toEqual({
                tagline: null,
                description: null,
            })
        })
    })

    describe("bareConnectionModelId / modelDisplayName", () => {
        it("strips a connection model key down to the model's own id", () => {
            // What a credential-set connection stores: "<connection>/<deployment>/<id>", and the
            // id can carry the deployment's own prefix too.
            expect(bareConnectionModelId("Agenta/custom/vertex_ai/gemini-3.6-flash")).toBe(
                "gemini-3.6-flash",
            )
            expect(bareConnectionModelId("Starter credits/custom/gpt-oss")).toBe("gpt-oss")
        })

        it("leaves anything that is not a connection model key alone", () => {
            // A family-prefixed id is two segments and must survive: stripping it would break
            // every catalog lookup that matches on the family prefix.
            expect(bareConnectionModelId("anthropic/claude-fable-5")).toBe(
                "anthropic/claude-fable-5",
            )
            expect(bareConnectionModelId("gpt-5.5")).toBe("gpt-5.5")
            expect(bareConnectionModelId("eu.anthropic.claude-haiku-4-5")).toBe(
                "eu.anthropic.claude-haiku-4-5",
            )
            // Second segment is a provider family, not a deployment — not a key.
            expect(bareConnectionModelId("some/openai/thing")).toBe("some/openai/thing")
        })

        it("names a connection model key by the catalog's curated name", () => {
            // The user-visible fix: the Model row and the picker read "GPT-5.5", never the key.
            expect(modelDisplayName(WITH_CATALOG, "pi_core", "Agenta/custom/openai/gpt-5.5")).toBe(
                "GPT-5.5",
            )
        })

        it("names the seeded connection's model from the catalog, prefix and all", () => {
            // The exact key a provisioned connection stores, with the deployment's own prefix on
            // the tail. Once the backend catalog carries the model, the row reads its name with no
            // frontend change — that is the whole contract this pins.
            expect(
                modelDisplayName(
                    WITH_CATALOG,
                    "pi_core",
                    "Agenta/custom/vertex_ai/gemini-3.6-flash",
                ),
            ).toBe("Gemini 3.6 Flash")
        })

        it("falls back to the bare id, never to a guessed prettification", () => {
            // A model the catalog does not carry: shown exactly as stored, minus the namespace.
            expect(
                modelDisplayName(WITH_CATALOG, "pi_core", "Agenta/custom/vertex_ai/gemini-4-ultra"),
            ).toBe("gemini-4-ultra")
        })

        it("still names an ordinary catalogued id, and returns the id for an unknown one", () => {
            expect(modelDisplayName(WITH_CATALOG, "pi_core", "claude-fable-5")).toBe("Fable")
            expect(modelDisplayName(WITH_CATALOG, "pi_core", "deepseek/deepseek-v4:nitro")).toBe(
                "deepseek/deepseek-v4:nitro",
            )
            expect(modelDisplayName(WITH_CATALOG, "pi_core", null)).toBe("")
        })
    })
})

describe("connectionUtils: isDeploymentProviderKind", () => {
    it("names deployment surfaces (hosting mechanisms, not model families)", () => {
        expect(isDeploymentProviderKind("bedrock")).toBe(true)
        expect(isDeploymentProviderKind("azure")).toBe(true)
        expect(isDeploymentProviderKind("vertex_ai")).toBe(true)
        expect(isDeploymentProviderKind("custom")).toBe(true)
        expect(isDeploymentProviderKind("sagemaker")).toBe(true)
        expect(isDeploymentProviderKind("BEDROCK")).toBe(true)
    })

    it("does not treat a plain provider family as a deployment kind", () => {
        expect(isDeploymentProviderKind("openai")).toBe(false)
        expect(isDeploymentProviderKind("anthropic")).toBe(false)
        expect(isDeploymentProviderKind(null)).toBe(false)
        expect(isDeploymentProviderKind(undefined)).toBe(false)
    })
})

describe("connectionUtils: vaultPickedProviderFamily (F1 — vault pick must persist a provider)", () => {
    it("prefers the family the model id itself encodes over the connection's own kind", () => {
        // A deployment-hosted id ("eu.anthropic...") already encodes anthropic — the connection's
        // own "bedrock" kind (a hosting mechanism) must not override it.
        expect(
            vaultPickedProviderFamily("eu.anthropic.claude-haiku-4-5", "bedrock", CAPABILITIES),
        ).toBe("anthropic")
    })

    it("falls back to the connection's own kind when it is already a plain family", () => {
        // The regression case: a plain custom connection (kind "openai") whose own model id
        // ("my-model-1") encodes no family. Before the fix this silently dropped the provider.
        expect(vaultPickedProviderFamily("my-model-1", "openai", CAPABILITIES)).toBe("openai")
    })

    it("never falls back to a deployment kind as the provider (not itself a model family)", () => {
        // No vendor-prefixed id AND the connection's own kind is a deployment surface: there is no
        // safe family to derive from these two alone, so the caller must write NO provider rather
        // than an invalid one (a deployment kind fails the server's harness/provider check).
        expect(vaultPickedProviderFamily("my-model-1", "bedrock", CAPABILITIES)).toBeNull()
    })

    it("resolves a deployment kind's family from the driving harness when it reaches only one", () => {
        // The live bug: a Bedrock connection under Claude Code, whose model id names only the model
        // ("claude-3-sonnet-20240229-v1:0"). Bedrock hosts many vendors, but Claude Code reaches
        // exactly one family, so the answer is not a guess — and it is the pair the server accepts.
        expect(
            vaultPickedProviderFamily(
                "claude-3-sonnet-20240229-v1:0",
                "bedrock",
                CAPABILITIES,
                "claude",
            ),
        ).toBe("anthropic")
        // A harness reaching several families leaves it undecidable — still null, never a guess.
        expect(
            vaultPickedProviderFamily("some-opaque-id", "bedrock", CAPABILITIES, "pi_core"),
        ).toBeNull()
    })

    it("returns null when neither the id nor the metadata provider resolve a family", () => {
        expect(vaultPickedProviderFamily("my-model-1", null, CAPABILITIES)).toBeNull()
        expect(vaultPickedProviderFamily(null, null, CAPABILITIES)).toBeNull()
    })

    it("still resolves the family from metadata alone when the id is absent", () => {
        expect(vaultPickedProviderFamily(null, "openai", CAPABILITIES)).toBe("openai")
    })

    it("writes NO provider for an OpenAI-compatible (custom) connection", () => {
        // A named custom connection routes by slug alone. Its models are stored as `model_keys`
        // ("<name>/custom/<model>") and the resolver matches them against
        // `ModelRef.to_model_string()`, which a written provider turns into "<provider>/<key>" —
        // matching no key, so the raw id reaches the endpoint. The resolver supplies the family
        // itself (`resolved_provider` normalizes a provider-less custom connection to openai).
        expect(vaultPickedProviderFamily("gpt-oss", "custom", CAPABILITIES)).toBeNull()
        expect(vaultPickedProviderFamily("qwen2.5-coder:7b", "custom", CAPABILITIES)).toBeNull()
    })

    it("writes no provider for a custom connection even when the id encodes a family", () => {
        // The prefix would break the model_keys match just the same, and "anthropic/" is not a
        // route the OpenAI-compatible endpoint understands.
        expect(
            vaultPickedProviderFamily("eu.anthropic.claude-haiku-4-5", "custom", CAPABILITIES),
        ).toBeNull()
    })
})

describe("connectionUtils: a custom pick keeps the slug and omits the provider", () => {
    // Mirrors what `useModelHarness.writeModel` composes for a picked OpenAI-compatible option: the
    // option's own connection slug (threaded through `metadata.connectionSlug`) is the whole
    // routing identity, and no provider rides along to prefix the model id.
    it("composes a ModelRef with the agenta slug and no provider key", () => {
        const provider = vaultPickedProviderFamily("gpt-oss", "custom", CAPABILITIES)
        const ref = composeModelValue({
            modelId: "gpt-oss",
            provider,
            mode: "agenta",
            slug: "my-gateway",
        })
        expect(ref).toEqual({
            model: "gpt-oss",
            connection: {mode: "agenta", slug: "my-gateway"},
        })
        expect(ref).not.toHaveProperty("provider")
    })
})

describe("modelIconProvider", () => {
    it("names a built-in model's vendor from its id, not the protocol it is stored with", () => {
        const llm = {
            model: "google/gemini-4-neon",
            provider: "openai",
            connection: {mode: "agenta", slug: "agenta", namespace: "builtin"},
        }
        expect(modelIconProvider(llm)).toBe("google")
    })

    it("falls back to the Agenta mark for a built-in model with no vendor prefix", () => {
        const llm = {
            model: "gpt-5.5",
            provider: "openai",
            connection: {mode: "agenta", slug: "mock", namespace: "builtin"},
        }
        expect(modelIconProvider(llm)).toBe("agenta")
    })

    it("keeps the stored provider for any other connection", () => {
        expect(modelIconProvider({model: "openai/gpt-6.2-sol", provider: "openrouter"})).toBe(
            "openrouter",
        )
        expect(modelIconProvider({model: "anthropic/claude-haiku-5-5"})).toBe("anthropic")
        expect(modelIconProvider({model: "", provider: "openai"})).toBeNull()
    })
})
