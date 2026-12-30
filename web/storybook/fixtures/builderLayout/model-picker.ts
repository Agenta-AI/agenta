import {transformSecret} from "@agenta/entities/secret"
import type {ProviderGroup} from "@agenta/ui/select-llm-provider"

import type {StoryScope} from "../../.storybook/decorators/withAgentaData"

export const MODEL_PICKER_USER_ID = "0193a000-0000-7000-8000-0000000000aa"

type SecretRow = Parameters<typeof transformSecret>[0][number]

const subscription = (id: string, provider: string, name: string, loginState: string) =>
    ({
        id,
        slug: provider,
        kind: "subscription_provider",
        header: {name},
        value_status: {configured: true},
        data: {
            provider,
            harnesses: provider === "chatgpt" ? ["codex"] : ["claude"],
            models: [],
            login_state: loginState,
            login_version: 1,
            login_generation: 1,
            login_error: null,
        },
    }) as unknown as SecretRow

const apiKey = (id: string, kind: string, name: string) =>
    ({
        id,
        slug: kind,
        kind: "provider_key",
        header: {name},
        value_status: {configured: true},
        data: {kind, provider: {key: "sk-••••f2K"}},
    }) as unknown as SecretRow

/** The models `builtin/agenta` serves, in the API's order (`AGENTA_MODELS`, gateways catalog). */
export const AGENTA_BUILTIN_MODELS = [
    "google/gemini-3.8-flash",
    "google/gemini-3.7-flash",
    "google/gemini-4-hydrogen",
    "google/gemini-4-argon",
    "google/gemini-4-carbon",
    "google/gemini-4-neon",
] as const

const piEntry = (id: string, provider: string, name: string, label: string | null = null) => ({
    id,
    provider,
    source: label ? "curated" : "generated",
    name,
    label,
})

/**
 * The `pi_core` record of `GET /workflows/catalog/harnesses/` for the built-in models: Pi runs the
 * built-in endpoint (chat completions), and its catalog carries the Gemini entries the SDK
 * publishes (`pi_models.generated.json` with the curated labels on top), in that file's order.
 */
export const BUILTIN_HARNESS_CATALOG = {
    pi_core: {
        providers: ["openai", "anthropic", "gemini", "openrouter"],
        deployments: ["direct", "custom", "bedrock"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "provider/id",
        models: {openai: ["gpt-5.5", "gpt-5.5-mini"]},
        model_catalog: [
            piEntry("gemini/gemini-3.7-flash", "gemini", "Gemini 3.7 Flash"),
            piEntry("gemini/gemini-3.8-flash", "gemini", "Gemini 3.8 Flash", "Gemini 3.8 Flash"),
            piEntry("gemini/gemini-4-argon", "gemini", "Gemini 4 Argon"),
            piEntry("gemini/gemini-4-carbon", "gemini", "Gemini 4 Carbon", "Gemini 4 Carbon"),
            piEntry("gemini/gemini-4-hydrogen", "gemini", "Gemini 4 Hydrogen", "Gemini 4 Hydrogen"),
            piEntry("gemini/gemini-4-neon", "gemini", "Gemini 4 Neon", "Gemini 4 Neon"),
            piEntry("openrouter/google/gemini-3.7-flash", "openrouter", "Google: Gemini 3.7 Flash"),
            piEntry("openrouter/google/gemini-3.8-flash", "openrouter", "Google: Gemini 3.8 Flash"),
            piEntry("openrouter/google/gemini-4-argon", "openrouter", "Google: Gemini 4 Argon"),
            piEntry("openrouter/google/gemini-4-carbon", "openrouter", "Google: Gemini 4 Carbon"),
            piEntry(
                "openrouter/google/gemini-4-hydrogen",
                "openrouter",
                "Google: Gemini 4 Hydrogen",
            ),
            piEntry("openrouter/google/gemini-4-neon", "openrouter", "Google: Gemini 4 Neon"),
        ],
    },
}

/** F09 f1c: the project's queries plus the harness catalog, so the built-in card resolves the
 * model names and the harnesses that run the built-in models. */
export function builtinModelsQueries(scope: StoryScope): [readonly unknown[], unknown][] {
    return [
        ...modelProvidersQueries(scope),
        [["workflows", "catalog", "harnesses"], BUILTIN_HARNESS_CATALOG],
    ]
}

/**
 * F09 f1: the built-in models, a ChatGPT subscription, a Claude subscription that needs a new
 * sign-in, and Anthropic and OpenAI keys.
 */
export function modelProvidersQueries(scope: StoryScope): [readonly unknown[], unknown][] {
    return [
        [
            ["vault", "secrets", MODEL_PICKER_USER_ID, scope.projectId],
            transformSecret([
                subscription("sub-chatgpt", "chatgpt", "ChatGPT", "ready"),
                subscription("sub-claude", "claude", "Claude", "refresh_failed"),
                apiKey("key-anthropic", "anthropic", "Anthropic"),
                apiKey("key-openai", "openai", "OpenAI"),
            ]),
        ],
        [
            ["gateways", "llms", "builtin", scope.projectId],
            [{slug: "agenta", models: [...AGENTA_BUILTIN_MODELS]}],
        ],
    ]
}

const pick = (connection: string, value: string, label: string) => ({
    value,
    label,
    key: `${connection}:${value}`,
})

/** F01 f2: the model groups of the canvas, as the picker builds them. */
export const MODEL_PICKER_GROUPS: ProviderGroup[] = [
    {
        key: "builtin:agenta",
        label: "Agenta",
        tag: "Built-in",
        iconKey: "agenta",
        options: [],
        sections: [
            {
                key: "pi_core",
                label: "Pi",
                iconKey: "pi_core",
                options: [
                    pick("builtin", "google/gemini-3.8-flash", "Gemini 3.8 Flash"),
                    pick("builtin", "google/gemini-4-argon", "Gemini 4 Argon"),
                    pick("builtin", "google/gemini-3.7-flash", "Gemini 3.7 Flash"),
                ],
            },
        ],
    },
    {
        key: "anthropic",
        label: "Anthropic",
        tag: "Organization",
        iconKey: "anthropic",
        options: [],
        sections: [
            {
                key: "claude",
                label: "Claude Code",
                iconKey: "claude",
                options: [
                    pick("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
                    pick("anthropic", "claude-opus-5-5", "Claude Opus 5.5"),
                    pick("anthropic", "claude-haiku-5-5", "Claude Haiku 5.5"),
                ],
            },
        ],
    },
    {
        key: "openai",
        label: "OpenAI",
        iconKey: "openai",
        options: [],
        sections: [
            {
                key: "pi_core",
                label: "Pi",
                iconKey: "pi_core",
                options: [
                    pick("openai", "gpt-5.5", "GPT-5.5"),
                    pick("openai", "gpt-5.5-mini", "GPT-5.5 mini"),
                ],
            },
        ],
    },
    {
        key: "chatgpt",
        label: "ChatGPT subscription",
        tag: "Subscription",
        iconKey: "openai",
        options: [],
        sections: [
            {
                key: "codex",
                label: "Codex",
                iconKey: "codex",
                options: [pick("chatgpt", "gpt-5.6-sol", "GPT-5.6 Sol")],
            },
        ],
    },
    {
        key: "claude-subscription",
        label: "Claude subscription",
        tag: "Subscription",
        iconKey: "anthropic",
        disabled: true,
        action: {label: "Sign in", onSelect: () => undefined},
        options: [],
    },
].map((group) => ({
    ...group,
    options: (group.sections ?? []).flatMap((section) => section.options),
}))
