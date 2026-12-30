import type {SchemaProperty} from "@agenta/entities/shared"
import {SchemaPropertyRenderer} from "@agenta/entity-ui/drill-in"
import type {Meta, StoryObj} from "@storybook/nextjs"

import type {StoryScope} from "../../.storybook/decorators/withAgentaData"
import {integrationQueries, GITHUB_WORK, SLACK_OPS} from "../../fixtures/gatewayIntegration"

// The Agent tab: its sections, from the schema and the harness catalog.
const meta = {
    title: "@agenta/entity-ui/DrillIn/AgentTemplateControl",
    component: SchemaPropertyRenderer,
    parameters: {
        layout: "padded",
        docs: {
            description: {
                component:
                    "Agent config panel. Data-connected container (harness catalog, vault secrets, " +
                    "section-change diff) rendered through its real dispatch path — " +
                    "`SchemaPropertyRenderer` on an `x-ag-type: agent-template` schema, which " +
                    "lazy-loads the code-split control.",
            },
        },
    },
} satisfies Meta<typeof SchemaPropertyRenderer>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => undefined

// ---------------------------------------------------------------------------
// Fixtures — the agent-template schema + a populated value
// ---------------------------------------------------------------------------

/**
 * The `agent-template` catalog type, trimmed to the fields the panel gates its sections on.
 * `x-ag-harness-ref` is what opts the harness field into the catalog-driven capability map
 * (seeded below), which is in turn what makes the MCP section available.
 */
const AGENT_SCHEMA = {
    type: "object",
    "x-ag-type": "agent-template",
    title: "Agent",
    properties: {
        instructions: {
            // schema-gen emits the wrapper class name here; the panel rejects leading-underscore
            // titles and falls back to the literal "Instructions".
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
                    enum: ["claude_code", "codex"],
                    "x-ag-harness-ref": "harnesses",
                },
            },
        },
        tools: {title: "Tools", type: "array", items: {type: "object"}},
        mcps: {title: "MCPs", type: "array", items: {type: "object"}},
        skills: {title: "Skills", type: "array", items: {type: "object"}},
        sandbox: {
            title: "Sandbox",
            type: "object",
            properties: {kind: {type: "string", enum: ["local", "e2b"]}},
        },
    },
}

/** A schema with none of the agent fields — the panel's empty branch. */
const EMPTY_SCHEMA = {type: "object", "x-ag-type": "agent-template", properties: {}}

const AGENT_VALUE = {
    instructions: {agents_md: "# AGENTS.md\n\nBe terse. Answer in one line."},
    llm: {
        model: "claude-sonnet-4-5",
        provider: "anthropic",
        connection: {mode: "agenta"},
    },
    harness: {kind: "claude_code"},
    tools: [
        {
            type: "gateway_connection",
            connection: {provider: "composio", integration: "github", slug: GITHUB_WORK.slug ?? ""},
            policy: {permissions: {default: "allow", tools: {}}},
        },
        {
            type: "reference",
            name: "triage_ticket",
            slug: "support-triage",
            ref_by: "version",
            version: "3",
            description: "Reads a support ticket and returns its severity and owning team.",
        },
    ],
    // The stored shape (`buildMcpAgentItem`): the item names a project connection by slug.
    mcps: [
        {
            name: "linear",
            connection: {type: "gateway", namespace: "custom", slug: "linear"},
            policy: {tools: {mode: "all"}},
        },
        {
            name: "posthog",
            connection: {type: "gateway", namespace: "custom", slug: "posthog"},
            policy: {tools: {mode: "all"}},
        },
    ],
    skills: [
        {name: "release-notes", description: "Draft release notes from a changelog"},
        // A built-in skill: the same mark, the "Agenta" tag, read-only.
        {
            "@ag.embed": {"@ag.references": {workflow: {slug: "__ag__web-search"}}},
            name: "web-search",
        },
    ],
    sandbox: {kind: "local"},
}

/** An agent with the schema present but nothing configured — every list section is empty. */
const BLANK_VALUE = {instructions: {agents_md: ""}, harness: {kind: "claude_code"}}

/**
 * The harness catalog (`["workflows","catalog","harnesses"]` — global and project-independent,
 * see `entities/workflow/state/inspectMeta.ts`). Without it `mcpSupported` is false and the
 * model picker falls back to its unfiltered form.
 */
const HARNESS_CATALOG = {
    claude_code: {
        providers: ["anthropic"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "alias",
        models: {anthropic: ["claude-sonnet-4-5", "claude-opus-4-1"]},
        mcp: {user_servers: {connection_types: ["http"], credentials: ["bearer"]}},
    },
    codex: {
        providers: ["openai"],
        connection_modes: ["agenta", "self_managed"],
        model_selection: "provider/id",
        models: {openai: ["gpt-5", "gpt-5-mini"]},
        mcp: {user_servers: null},
    },
}

/**
 * The project connections the MCP rows point at. PostHog's stored key is no longer accepted, so
 * its connection reads "Login expired" in the add drawer. The rail row's needs-setup tag comes
 * from the revision's requirements query, which this panel-only story has no revision for.
 */
const mcpEndpoint = (slug: string, name: string, url: string, isValid = true) => ({
    id: `mcp-${slug}`,
    slug,
    name,
    auth_mode: "api_key",
    secret_id: `sec-${slug}`,
    flags: isValid ? {} : {is_valid: false},
    data: {route: {base_url: url}},
})
const MCP_ENDPOINTS = [
    mcpEndpoint("linear", "Linear", "https://mcp.linear.app/mcp"),
    mcpEndpoint("posthog", "PostHog", "https://mcp.posthog.com/mcp", false),
]

// The integration queries come along so the Integrations rows resolve their app name and logo.
const agentQueries = (scope: StoryScope): [readonly unknown[], unknown][] => [
    [["workflows", "catalog", "harnesses"], HARNESS_CATALOG],
    [["mcp-endpoints", undefined, scope.projectId], MCP_ENDPOINTS],
    ...integrationQueries(scope, {connections: [GITHUB_WORK, SLACK_OPS]}),
]

// ---------------------------------------------------------------------------
// Container stories (data seam)
// ---------------------------------------------------------------------------

const renderPanel = (schema: unknown, value: unknown, disabled?: boolean) => (
    <div className="max-w-[520px]">
        <SchemaPropertyRenderer
            schema={schema as SchemaProperty}
            label="Agent"
            value={value}
            onChange={noop}
            disabled={disabled}
        />
    </div>
)

/** Everything configured: model + harness, instructions, an integration, a subagent, an MCP server, a skill. */
export const Configured: Story = {
    args: {
        schema: AGENT_SCHEMA as SchemaProperty,
        label: "Agent",
        value: AGENT_VALUE,
        onChange: noop,
    },
    parameters: {agenta: {queries: agentQueries}},
    render: () => renderPanel(AGENT_SCHEMA, AGENT_VALUE),
}

/** Schema present, nothing configured — every list section shows its one line of help. */
export const Blank: Story = {
    args: {
        schema: AGENT_SCHEMA as SchemaProperty,
        label: "Agent",
        value: BLANK_VALUE,
        onChange: noop,
    },
    parameters: {agenta: {queries: agentQueries}},
    render: () => renderPanel(AGENT_SCHEMA, BLANK_VALUE),
}

/**
 * No harness catalog fixture: the capability map never resolves, so the panel renders its
 * catalog-less fallback (no MCP section, unfiltered model picker) — the state a slow or failed
 * `/catalog/harnesses` produces in the app.
 */
export const CatalogUnavailable: Story = {
    args: {
        schema: AGENT_SCHEMA as SchemaProperty,
        label: "Agent",
        value: AGENT_VALUE,
        onChange: noop,
    },
    parameters: {agenta: {queries: []}},
    render: () => renderPanel(AGENT_SCHEMA, AGENT_VALUE),
}

/** Read-only (a run is in flight): no "+" and no row action. */
export const Disabled: Story = {
    args: {
        schema: AGENT_SCHEMA as SchemaProperty,
        label: "Agent",
        value: AGENT_VALUE,
        onChange: noop,
        disabled: true,
    },
    parameters: {agenta: {queries: agentQueries}},
    render: () => renderPanel(AGENT_SCHEMA, AGENT_VALUE, true),
}

/** A resolved schema that declares no agent fields — the panel's empty note. */
export const EmptySchema: Story = {
    args: {schema: EMPTY_SCHEMA as SchemaProperty, label: "Agent", value: {}, onChange: noop},
    parameters: {agenta: {queries: agentQueries}},
    render: () => renderPanel(EMPTY_SCHEMA, {}),
}
