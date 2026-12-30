import type {
    ToolCatalogAction,
    ToolCatalogIntegrationDetails,
    ToolConnection,
} from "@agenta/entities/gatewayTool"

import type {StoryScope} from "../../.storybook/decorators/withAgentaData"
import {integrationQueries} from "../gatewayIntegration"

/**
 * The agent "Support triage" as the section values of canvas frame S02 (Configuration panel).
 * Milestones add their own fixtures in `builderLayout/<slug>.ts` and reuse this one.
 */

export const AGENT_NAME = "Support triage"

/** The model line of the Model section. */
export const MODEL_SUMMARY = "Claude Code · Sonnet 5.5"

export const AGENTS_MD =
    "You are Support triage. You read each new support ticket, decide its urgency and category, label it in Zendesk, and draft a first reply in plain words. You never send a reply yourself."

/** Names of the two attached secrets. The agent value stores no secret names, so they are data only. */
export const SECRET_NAMES = ["ZENDESK_API_TOKEN", "ZENDESK_SUBDOMAIN"]

/** The complete Zendesk action catalog, as the catalog endpoint returns it. */
export const ZENDESK_TOOLS: ToolCatalogAction[] = [
    {
        key: "ZENDESK_GET_TICKET",
        name: "Get ticket",
        description: "Read one ticket",
        read_only: true,
    },
    {
        key: "ZENDESK_LIST_TICKETS",
        name: "List tickets",
        description: "Read tickets",
        read_only: true,
    },
    {
        key: "ZENDESK_SEARCH_TICKETS",
        name: "Search tickets",
        description: "Search tickets by text",
        read_only: true,
    },
    {
        key: "ZENDESK_UPDATE_TICKET",
        name: "Update ticket",
        description: "Change a ticket's fields and tags",
        read_only: false,
    },
    {
        key: "ZENDESK_ADD_COMMENT",
        name: "Add comment",
        description: "Add a comment to a ticket",
        read_only: false,
    },
    {
        key: "ZENDESK_DELETE_TICKET",
        name: "Delete ticket",
        description: "Remove a ticket",
        read_only: false,
    },
]

const ZENDESK_DETAIL: ToolCatalogIntegrationDetails = {
    key: "zendesk",
    name: "Zendesk",
    description: "Tickets, users and comments",
    logo: "https://logos.composio.dev/api/zendesk",
    categories: ["Support"],
    auth_schemes: ["oauth"],
    actions_count: ZENDESK_TOOLS.length,
}

const ZENDESK_CONNECTION = {
    id: "conn-zendesk",
    slug: "zendesk",
    name: "Zendesk",
    provider_key: "composio",
    integration_key: "zendesk",
    flags: {is_active: true, is_valid: true},
} as ToolConnection

/** One Claude tier alias as the SDK's curated catalog lists it (`claude_models.curated.json`). */
const claudeAlias = (
    id: string,
    label: string,
    tagline: string,
    name: string | null,
    ratings: {cost: number; intelligence: number; speed: number} | null,
) => ({
    id,
    provider: "anthropic",
    source: "curated",
    name,
    label,
    tagline,
    context_window: name ? 1000000 : null,
    modalities: ["text", "image"],
    ratings,
})

/**
 * The `claude` record of `GET /workflows/catalog/harnesses/`, as the SDK's capabilities publish
 * it: Claude Code names a model by its tier alias, and the curated catalog labels each alias.
 */
export const HARNESS_CATALOG = {
    claude: {
        providers: ["anthropic"],
        deployments: ["direct", "custom", "bedrock", "vertex_ai", "vertex"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "alias",
        models: {anthropic: ["default", "sonnet", "haiku", "opus", "fable"]},
        model_catalog: [
            claudeAlias("default", "Default", "Claude Code's own pick", null, null),
            claudeAlias("sonnet", "Sonnet 5.5", "Balanced for daily work", "Claude Sonnet 5.5", {
                cost: 4,
                intelligence: 3,
                speed: 4,
            }),
            claudeAlias("haiku", "Haiku 5.5", "Fastest and cheapest", "Claude Haiku 5.5", {
                cost: 5,
                intelligence: 2,
                speed: 5,
            }),
            claudeAlias("opus", "Opus 5.5", "Strong reasoning", "Claude Opus 5.5", {
                cost: 3,
                intelligence: 4,
                speed: 3,
            }),
            claudeAlias("fable", "Fable 5.2", "Most capable", "Claude Fable 5.2", {
                cost: 2,
                intelligence: 5,
                speed: 3,
            }),
        ],
        mcp: {user_servers: {connection_types: ["http"], credentials: ["bearer"]}},
    },
}

export const AGENT_SCHEMA = {
    type: "object",
    "x-ag-type": "agent-template",
    title: "Agent",
    properties: {
        instructions: {
            title: "_InstructionsSchema",
            type: "object",
            properties: {agents_md: {type: "string"}},
        },
        llm: {title: "Model", type: "object"},
        harness: {
            title: "Harness",
            type: "object",
            properties: {
                kind: {
                    type: "string",
                    title: "Harness",
                    // The SDK's harness field: the bare values and their display names.
                    enum: ["pi_core", "claude", "codex"],
                    oneOf: [
                        {
                            const: "pi_core",
                            title: "Pi",
                            "x-ag-harness-slug": "agenta:harness:pi_core:v0",
                        },
                        {
                            const: "claude",
                            title: "Claude Code",
                            "x-ag-harness-slug": "agenta:harness:claude:v0",
                        },
                        {
                            const: "codex",
                            title: "Codex",
                            "x-ag-harness-slug": "agenta:harness:codex:v0",
                        },
                    ],
                    "x-ag-harness-ref": "harness",
                },
            },
        },
        tools: {title: "Tools", type: "array", items: {type: "object"}},
        mcps: {title: "MCPs", type: "array", items: {type: "object"}},
        skills: {title: "Skills", type: "array", items: {type: "object"}},
        sandbox: {
            title: "Sandbox",
            type: "object",
            properties: {kind: {type: "string", enum: ["local"]}},
        },
    },
}

export interface AgentConfigFixture {
    schema: typeof AGENT_SCHEMA
    value: Record<string, unknown>
    secretNames: string[]
    /** Query cache entries for `parameters.agenta.queries`. */
    queries: [readonly unknown[], unknown][]
}

export function makeAgentConfigFixture(scope: StoryScope): AgentConfigFixture {
    const integration = integrationQueries(scope, {
        connections: [ZENDESK_CONNECTION],
        catalogIntegrations: [ZENDESK_DETAIL],
    }).filter(([key]) => !(key[0] === "tools" && key[2] === "integrationDetail"))
    return {
        schema: AGENT_SCHEMA,
        secretNames: SECRET_NAMES,
        value: {
            instructions: {agents_md: AGENTS_MD},
            llm: {
                // Claude Code names a model by its tier alias.
                model: "sonnet",
                provider: "anthropic",
                connection: {mode: "agenta"},
            },
            harness: {kind: "claude"},
            tools: [
                {
                    type: "gateway_connection",
                    connection: {
                        provider: "composio",
                        integration: "zendesk",
                        slug: ZENDESK_CONNECTION.slug ?? "",
                    },
                    policy: {permissions: {default: "allow", tools: {}}},
                },
            ],
            mcps: [],
            skills: [
                {
                    name: "ticket-labels",
                    description: "Label a ticket by urgency and category",
                    body: "...",
                },
                {
                    name: "reply-drafts",
                    description: "Draft a first reply in plain words",
                    body: "...",
                },
            ],
            runner: {permissions: {default: "allow_reads"}},
            sandbox: {kind: "local"},
        },
        queries: [
            [["workflows", "catalog", "harnesses"], HARNESS_CATALOG],
            [["mcp-endpoints", undefined, scope.projectId], []],
            [
                ["tools", "catalog", "integrationDetail", "composio", "zendesk"],
                {integration: ZENDESK_DETAIL},
            ],
            // The complete Zendesk action catalog: the integration view groups its tools from it.
            [
                ["tools", "catalog", "integrationCatalog", scope.projectId, "composio", "zendesk"],
                ZENDESK_TOOLS,
            ],
            ...integration,
        ],
    }
}
