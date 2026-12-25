/**
 * toolPermission — find the configuration field that holds a runtime tool gate's own permission,
 * and set it.
 *
 * The approval card's "Always auto-approve" writes `allow` into that field (config write-through:
 * the run reads the draft config, so the change takes effect on the in-flight resume and every
 * future run; auto-save carries it to triggers). The gate's name is canonicalized first
 * (`canonicalClientToolName`), so Pi, Claude and Codex resolve one tool to one field. In order:
 *
 *  1. an Agenta tool: a `type: "platform"` entry for the op → its `permission` (the resolver
 *     keeps it over the `agenta_tools` key), else a key of the agent's own `agenta_tools` entry →
 *     that key's value;
 *  2. a gateway tool: a `run_tool` call → the tool's value in its `gateway_connection` policy,
 *     under the key the runner resolved (`gatewayTool` on the approval), or a legacy gateway
 *     entry → its `permission`;
 *  3. a custom function tool or a `type: "platform"` entry → its `permission`;
 *  4. a user MCP tool → the tool's entry in its `mcps[]` item's `policy.tool_permissions`, under
 *     the server and the server's own tool name the runner resolved (`mcpTool` on the approval);
 *  5. a harness tool (`bash`, `Write`, ...) → an allow rule in `harness.permissions`.
 *
 * Client tools ask for input, not for approval, and never match. An MCP tool whose approval does
 * not carry `mcpTool` never matches: its rendered name (`mcp__a__b__c`) cannot be split into the
 * server and the tool reliably. A tool we ship that has no field above, and a gateway slug no
 * entry matches, never get a harness rule: the runner reads their own permission first, so the
 * rule would never apply.
 *
 * The matcher mirrors the runtime wire name: a gateway gate arrives as the slug
 * `tools__{provider}__{integration}__{action}__{connection}` (see `parseGatewayToolName`), and a
 * custom function tool arrives as its bare `function.name`.
 */
import {
    effectiveToolPermission,
    isMcpPermission,
    isMisCasedPolicy,
    isPerTool,
    isToolHidden,
    readMcpPolicy,
    setNewToolPermission,
    setToolPermission,
    type McpServerPolicy,
} from "@agenta/entities/mcpEndpoint/toolPolicy"
import {readAgentaTools, writeAgentaTools} from "@agenta/entities/workflow/agentaTools"
import {canonicalClientToolName, CLIENT_TOOL_NAMES} from "@agenta/shared/clientTools"
import {SHIPPED_TOOL_NAMES} from "@agenta/shared/shippedTools"
import {parseGatewayToolSlug} from "@agenta/shared/utils"

import {mergeToolPermission, savedToolPermission} from "./integrationPolicy"
import {PI_BUILTIN_RULE_NAMES} from "./piPermissions"
import {
    parseGatewayConnection,
    type GatewayConnectionPermissions,
    type GatewayPermission,
    parseGatewayTool,
} from "./toolUtils"

/** A legacy per-tool entry's `permission`. The connection policy's values minus `inherit` and
 *  `allow_reads`, which only a `gateway_connection` entry can hold. */
type ToolPermission = Exclude<GatewayPermission, "inherit" | "allow_reads">

const isRecord = (v: unknown): v is Record<string, unknown> =>
    Boolean(v && typeof v === "object" && !Array.isArray(v))

const asPermission = (v: unknown): ToolPermission | undefined =>
    v === "allow" || v === "ask" || v === "deny" ? v : undefined

interface TemplateLocation {
    template: Record<string, unknown>
    /** Rebuild the full `parameters` object from an updated template. */
    wrap: (nextTemplate: Record<string, unknown>) => Record<string, unknown>
}

/**
 * The agent template lives at `parameters.agent` (the playground shape) or IS the parameters (a bare
 * template). Mirror `buildAgentRequest`'s `withAgentRunDefaults` so a write lands exactly where the
 * run reads from.
 */
export function locateTemplate(parameters: Record<string, unknown>): TemplateLocation {
    if (isRecord(parameters.agent)) {
        const agent = parameters.agent
        return {template: agent, wrap: (next) => ({...parameters, agent: next})}
    }
    return {template: parameters, wrap: (next) => next}
}

/**
 * Index of the `tools[]` entry a runtime gate `toolName` refers to, or -1. A gateway tool (canonical
 * `{type:"gateway"}` or a legacy function-name slug) matches by its {provider, integration, action,
 * connection} identity; a custom function tool matches by `function.name`, and a
 * `{type:"platform"}` entry by its `op`. The name is canonicalized first, so a harness wrapper
 * (`mcp__agenta-tools__`, `mcp.agenta-tools.`) does not hide the entry.
 */
function matchToolIndex(tools: unknown[], gateName: string): number {
    const toolName = canonicalClientToolName(gateName)
    const slug = parseGatewayToolSlug(toolName)
    for (let i = 0; i < tools.length; i++) {
        const entry = tools[i]
        if (!isRecord(entry)) continue
        if (slug) {
            const g = parseGatewayTool(entry)
            if (
                g &&
                g.provider === slug.provider &&
                g.integration === slug.integration &&
                g.action === slug.action &&
                g.connection === slug.connection
            ) {
                return i
            }
            continue
        }
        const fn = isRecord(entry.function) ? entry.function : null
        if (fn && typeof fn.name === "string" && fn.name === toolName) return i
        if (entry.type === "platform" && entry.op === toolName) return i
    }
    return -1
}

interface GrantableTool {
    /** The current per-tool permission on the matched entry, if one is set. */
    permission?: ToolPermission
}

// ---------------------------------------------------------------------------
// Harness tools (bash / Terminal / Write / …): the `harness.permissions.allow` path
// ---------------------------------------------------------------------------
//
// A harness tool carries NO per-tool `permission`. The only lever is an authored rule:
// `harness.permissions.allow += [<gate name>]` flows through `wire_author_permission_rules` into a
// runner rule `{pattern, permission:"allow"}`, while `runner.permissions.default` stays as authored.
// Works on Pi AND Claude —
// `_parse_harness_slice` reads `harness.permissions` for any harness.
//
// THE PATTERN IS THE GATE NAME, VERBATIM. The runner matches a rule against `gate.toolName`
// (permission-plan.ts `ruleMatches`), and `gate.toolName` is exactly what the approval card shows:
// the runner stamps it onto the gate as `resolvedName` (acp-interactions.ts) and the SDK's
// `_approval_tool_name` prefers that field for the part. Do NOT "canonicalize" the name — an ACP
// gate reports `Terminal` verbatim (buildGateDescriptor: `spec?.name ?? displayName`), so an
// invented rule name would silently never match. The one tolerance: the seven Pi built-ins, which
// the runner matches case-insensitively, so the pattern is written under the canonical name the
// rule editor also offers.

/** The seven built-ins by lower-cased name, so a gate can be written under its canonical name. */
const PI_BUILTIN_CANONICAL_NAMES = new Map<string, string>(
    PI_BUILTIN_RULE_NAMES.map((name) => [name.toLowerCase(), name]),
)

/**
 * The runner rule pattern for a gate, or `null` when no rule can let it run:
 *  - a client tool, which asks for input, not for approval;
 *  - a tool our own MCP server wraps for a harness (`mcp__agenta-tools__x`, `mcp.agenta-tools.x`):
 *    the runner matches rules against the bare tool name, so the wrapped name would match nothing.
 *    Such a tool is an Agenta tool, and its permission lives in the `agenta_tools` entry;
 *  - an MCP tool: `wire_author_permission_rules` DROPS `mcp__` patterns from the runner plan, so
 *    such a rule would silently never take effect, and Codex's `mcp.` names fare no better. An MCP
 *    tool's grant is its server's `policy.tool_permissions` (`findMcpTool`), or nothing.
 */
function gateRulePattern(toolName: string): string | null {
    if (!toolName) return null
    const canonical = canonicalClientToolName(toolName)
    if (CLIENT_TOOL_NAMES.has(canonical) || canonical !== toolName) return null
    if (toolName.startsWith("mcp__") || toolName.startsWith("mcp.")) return null
    // A built-in reaches the card lower-cased (the run frame's part is `tool-bash`); the rule list
    // reads one way only if both writers use the canonical name.
    return PI_BUILTIN_CANONICAL_NAMES.get(toolName.trim().toLowerCase()) ?? toolName
}

type HarnessRuleList = "allow" | "ask" | "deny"
type HarnessRuleLists = Record<HarnessRuleList, string[]>

/**
 * Whether an authored rule governs a gate pattern. The runner folds case for the seven built-in
 * names and compares every other name exactly (`toolNamesMatch` in `permission-plan.ts`); this
 * mirrors that, so a hand-typed `bash` is recognized as already covering the `Bash` gate.
 */
function ruleCoversPattern(rule: string, pattern: string): boolean {
    if (rule === pattern) return true
    const ruleKey = rule.trim().toLowerCase()
    return ruleKey === pattern.trim().toLowerCase() && PI_BUILTIN_CANONICAL_NAMES.has(ruleKey)
}

function listCovers(rules: string[], pattern: string): boolean {
    return rules.some((rule) => ruleCoversPattern(rule, pattern))
}

/**
 * Whether `pattern` runs without asking. The runner ranks deny above ask above allow, so an allow
 * entry shadowed by either list does not actually let the tool run.
 */
function runsWithoutAsking(lists: HarnessRuleLists, pattern: string): boolean {
    return (
        listCovers(lists.allow, pattern) &&
        !listCovers(lists.ask, pattern) &&
        !listCovers(lists.deny, pattern)
    )
}

function readStringList(source: Record<string, unknown>, key: string): string[] {
    const raw = source[key]
    return Array.isArray(raw) ? (raw.filter((v) => typeof v === "string") as string[]) : []
}

function readRuleLists(permissions: Record<string, unknown>): HarnessRuleLists {
    return {
        allow: readStringList(permissions, "allow"),
        ask: readStringList(permissions, "ask"),
        deny: readStringList(permissions, "deny"),
    }
}

function readHarnessPermissions(parameters: unknown): Record<string, unknown> {
    if (!isRecord(parameters)) return {}
    const {template} = locateTemplate(parameters)
    const harness = isRecord(template.harness) ? template.harness : {}
    return isRecord(harness.permissions) ? harness.permissions : {}
}

/** The authored `harness.permissions.allow` patterns. */
export function readHarnessAllowList(parameters: unknown): string[] {
    return readStringList(readHarnessPermissions(parameters), "allow")
}

interface GrantableHarnessTool {
    /** The runner rule pattern — the gate name, verbatim. */
    pattern: string
    /** Already present in `harness.permissions.allow`. */
    allowed: boolean
}

/**
 * Classify a gate as an allow-rule-able harness tool and report whether it's already allowed, or
 * `null` when it must stay gated. Callers must check `findGrantableTool` FIRST: a gateway/custom
 * tool has a `tools[]` entry whose per-tool `permission` outranks any rule.
 */
function findGrantableHarnessTool(
    parameters: unknown,
    toolName: string,
): GrantableHarnessTool | null {
    const pattern = gateRulePattern(toolName)
    if (!pattern || !isRecord(parameters)) return null
    const lists = readRuleLists(readHarnessPermissions(parameters))
    return {pattern, allowed: runsWithoutAsking(lists, pattern)}
}

/** Return a new `parameters` where `pattern` does (or does not, when `allowed` is false) run
 *  without asking. Granting also clears the pattern from `ask`/`deny`, which outrank `allow` at
 *  the runner. Preserves the rest of the harness/permissions object. */
function withHarnessToolAllow(
    parameters: unknown,
    pattern: string,
    allowed: boolean,
): Record<string, unknown> | null {
    if (!isRecord(parameters) || !pattern) return null
    const {template, wrap} = locateTemplate(parameters)
    const harness = isRecord(template.harness) ? {...template.harness} : {}
    const permissions = isRecord(harness.permissions) ? {...harness.permissions} : {}
    const lists = readRuleLists(permissions)
    if (allowed === runsWithoutAsking(lists, pattern))
        return wrap({...template, harness: {...harness, permissions}})

    const next: Record<string, unknown> = {...permissions}
    if (allowed) {
        if (!listCovers(lists.allow, pattern)) next.allow = [...lists.allow, pattern]
        for (const list of ["ask", "deny"] as const) {
            if (listCovers(lists[list], pattern))
                next[list] = lists[list].filter((rule) => !ruleCoversPattern(rule, pattern))
        }
    } else {
        // The exact inverse: the grant may have removed an ask rule, so the tool asks again.
        next.allow = lists.allow.filter((rule) => !ruleCoversPattern(rule, pattern))
        if (!listCovers(lists.ask, pattern)) next.ask = [...lists.ask, pattern]
    }
    return wrap({...template, harness: {...harness, permissions: next}})
}

/**
 * Find the grantable `tools[]` entry for a gate, or `null` when the gate is not a per-tool-config
 * tool (an Agenta tool, a builtin, MCP, a reference, or an unknown name).
 */
function findGrantableTool(parameters: unknown, toolName: string): GrantableTool | null {
    if (!isRecord(parameters) || !toolName) return null
    const {template} = locateTemplate(parameters)
    const tools = Array.isArray(template.tools) ? (template.tools as unknown[]) : []
    const i = matchToolIndex(tools, toolName)
    if (i < 0) return null
    return {permission: asPermission((tools[i] as Record<string, unknown>).permission)}
}

/**
 * Return a new `parameters` with the gate's tool entry set to `permission` (or its `permission` key
 * removed when `undefined` = inherit). Returns `null` when the gate is not grantable, so the caller
 * leaves the config untouched.
 */
function withToolPermission(
    parameters: unknown,
    toolName: string,
    permission: ToolPermission | undefined,
): Record<string, unknown> | null {
    if (!isRecord(parameters) || !toolName) return null
    const {template, wrap} = locateTemplate(parameters)
    const tools = Array.isArray(template.tools) ? (template.tools as unknown[]) : []
    const i = matchToolIndex(tools, toolName)
    if (i < 0) return null
    const entry = isRecord(tools[i]) ? {...(tools[i] as Record<string, unknown>)} : {}
    if (permission === undefined) delete entry.permission
    else entry.permission = permission
    const nextTools = tools.slice()
    nextTools[i] = entry
    return wrap({...template, tools: nextTools})
}

/** The agent template's `tools`, or an empty list. */
function readTools(parameters: unknown): unknown[] {
    if (!isRecord(parameters)) return []
    const {template} = locateTemplate(parameters)
    return Array.isArray(template.tools) ? (template.tools as unknown[]) : []
}

// ---------------------------------------------------------------------------
// Agenta tools: the agent's own `agenta_tools` entry
// ---------------------------------------------------------------------------

/** The value an Agenta tool holds in the agent's `agenta_tools` entry. */
type AgentaToolPermission = "allow" | "ask"

/** The gate's op and its value, when the op is a key of the agent's own `agenta_tools` entry. */
function findGrantableAgentaTool(
    parameters: unknown,
    toolName: string,
): {op: string; permission: AgentaToolPermission} | null {
    const map = readAgentaTools(readTools(parameters))
    if (!map) return null
    const op = canonicalClientToolName(toolName)
    return Object.hasOwn(map, op) ? {op, permission: map[op]} : null
}

const hasPlatformEntry = (parameters: unknown, op: string): boolean =>
    readTools(parameters).some(
        (tool) => isRecord(tool) && tool.type === "platform" && tool.op === op,
    )

/** Return a new `parameters` with `op` set to `permission` in the `agenta_tools` entry, or null
 *  when the op is not a key of the entry, so a tool the agent does not have is never turned on. */
function withAgentaToolPermission(
    parameters: unknown,
    op: string,
    permission: AgentaToolPermission,
): Record<string, unknown> | null {
    if (!isRecord(parameters)) return null
    const {template, wrap} = locateTemplate(parameters)
    const tools = Array.isArray(template.tools) ? (template.tools as unknown[]) : []
    const map = readAgentaTools(tools)
    if (!map || !Object.hasOwn(map, op)) return null
    return wrap({...template, tools: writeAgentaTools(tools, {...map, [op]: permission})})
}

// ---------------------------------------------------------------------------
// A `run_tool` gate: one tool of an integration's `gateway_connection` entry
// ---------------------------------------------------------------------------
//
// A connection entry gives the agent two derived tools, `search_tools` and `run_tool`, whatever it
// configures. The gate is `run_tool`. The runner resolves the call to an integration and to the
// configured tool key, and for an integration with several accounts to an account; the approval
// carries all three (`gatewayTool`). The model's own input may name the integration-prefixed action
// id, so nothing is read from it. The entry is chosen the way the runner chooses it
// (`planGatewayRun`).

/** The derived tool a `gateway_connection` entry runs its tools through. */
const GATEWAY_RUN_TOOL = "run_tool"

interface ConnectionToolRef {
    integration: string
    account?: string
    toolKey: string
}

const nonEmpty = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined

/** Index of the entry a `run_tool` call runs under, or -1 (none, or no account named where the
 *  integration has several). */
function connectionEntryIndex(tools: unknown[], integration: string, account?: string): number {
    const matches: number[] = []
    tools.forEach((tool, index) => {
        const view = parseGatewayConnection(tool)
        if (view && view.integration === integration) matches.push(index)
    })
    const accountOf = (index: number) => nonEmpty((tools[index] as Record<string, unknown>).account)
    if (account !== undefined) return matches.find((index) => accountOf(index) === account) ?? -1
    if (matches.some((index) => accountOf(index) !== undefined)) return -1
    return matches[0] ?? -1
}

/** The saved policy of the entry `ref` runs under, or null when there is no such entry. */
function connectionEntryPermissions(
    parameters: unknown,
    ref: Pick<ConnectionToolRef, "integration" | "account">,
): GatewayConnectionPermissions | null {
    const tools = readTools(parameters)
    const index = connectionEntryIndex(tools, ref.integration, ref.account)
    return index < 0 ? null : (parseGatewayConnection(tools[index])?.permissions ?? null)
}

/** The connection tool a `run_tool` gate runs, when the approval names it and its entry exists. */
function findConnectionTool(parameters: unknown, gate: ApprovalGateRef): ConnectionToolRef | null {
    const resolved = gate.gatewayTool
    if (canonicalClientToolName(gate.toolName) !== GATEWAY_RUN_TOOL || !resolved) return null
    const ref: ConnectionToolRef = {
        integration: resolved.integration,
        ...(resolved.account ? {account: resolved.account} : {}),
        toolKey: resolved.toolKey,
    }
    return connectionEntryPermissions(parameters, ref) ? ref : null
}

/** Return a new `parameters` with one tool of a connection entry set to `permission`. */
function withConnectionEntryToolPermission(
    parameters: unknown,
    ref: ConnectionToolRef,
    permission: GatewayPermission,
): Record<string, unknown> | null {
    if (!isRecord(parameters)) return null
    const {template, wrap} = locateTemplate(parameters)
    const tools = Array.isArray(template.tools) ? (template.tools as unknown[]) : []
    const index = connectionEntryIndex(tools, ref.integration, ref.account)
    const view = index < 0 ? null : parseGatewayConnection(tools[index])
    if (!view) return null
    const saved = tools[index] as Record<string, unknown>
    const policy = isRecord(saved.policy) ? saved.policy : {}
    const permissions = mergeToolPermission(view.permissions, ref.toolKey, permission)
    const next = tools.slice()
    // Only the policy's per-tool map changes; every other field of the entry stays as saved.
    next[index] = {...saved, policy: {...policy, permissions}}
    return wrap({...template, tools: next})
}

// ---------------------------------------------------------------------------
// A user MCP tool: one tool of an `mcps[]` item's per-tool policy
// ---------------------------------------------------------------------------
//
// The runner resolves the gate to a configured server (the item's `name`) and to the tool name
// that server advertises, which is the key `policy.tool_permissions` uses; the approval carries
// both (`mcpTool`). The harness-rendered name is never parsed here.
//
// The trap: a per-tool table is authoritative once it exists. A tool it does not name gets
// `new_tool_permission`, or `ask` when that is unset. It never gets the whole-server `permission`
// or the run's own ladder (authored rules, then the run default). So the first entry written into
// a server with no table can change the answer of every OTHER tool of that server. The rule:
//
//  - The policy is already per-tool: the floor and the other entries already decide for the other
//    tools, and the grant changes neither.
//  - The server has a whole-server `permission`: it decided for every tool, above any rule, so the
//    grant carries it into `new_tool_permission` and the other tools keep exactly that answer.
//  - Neither: each tool followed the run's ladder, and two tools of one server can inherit
//    different answers (a Codex rule names one tool as `mcp.<server>.<tool>`; a Claude settings
//    rule as `mcp__<server>__<tool>`). No floor value means "inherit", so no entry can be written
//    without changing the others, and the gate gets no box. The runner proves this in
//    `services/runner/tests/unit/mcp-grant-inheritance.test.ts`.

/** A user MCP tool, as the runner resolved it: the configured server and the tool name it
 *  advertises, which is the key `policy.tool_permissions` uses. */
export interface McpToolRef {
    /** The `mcps[].name` of the configured server. */
    server: string
    /** The tool name the server advertises. */
    toolName: string
}

/** The template's `mcps`, or an empty list. */
function readMcps(parameters: unknown): unknown[] {
    if (!isRecord(parameters)) return []
    const {template} = locateTemplate(parameters)
    return Array.isArray(template.mcps) ? (template.mcps as unknown[]) : []
}

/**
 * The one `mcps[]` item a grant for `ref` may write, with its index and saved policy, or null.
 *
 * Null when no single item has the name (the runner refuses every call under a name two items
 * share), when the policy uses the wire's field names (this reader cannot see its table), when
 * the filter hides the tool (`setToolPermission` refuses it), and when an entry would change the
 * server's other tools (see the rule above).
 */
function grantableMcpItem(
    mcps: unknown[],
    ref: McpToolRef,
): {index: number; item: Record<string, unknown>; policy: McpServerPolicy} | null {
    const matches = mcps.flatMap((item, index) =>
        isRecord(item) && item.name === ref.server ? [index] : [],
    )
    if (matches.length !== 1) return null
    const index = matches[0]
    const item = mcps[index] as Record<string, unknown>
    const policy = readMcpPolicy(item)
    if (isMisCasedPolicy(policy) || isToolHidden(policy, ref.toolName)) return null
    if (!isPerTool(policy) && !isMcpPermission(policy.permission)) return null
    return {index, item, policy}
}

/** Whether a per-tool entry may allow this MCP tool. */
function isGrantableMcpTool(parameters: unknown, ref: McpToolRef): boolean {
    return grantableMcpItem(readMcps(parameters), ref) !== null
}

/** Return a new `parameters` with one tool of an `mcps[]` item set to `permission`. */
function withMcpItemToolPermission(
    parameters: unknown,
    ref: McpToolRef,
    permission: "allow" | "ask",
): Record<string, unknown> | null {
    if (!isRecord(parameters)) return null
    const {template, wrap} = locateTemplate(parameters)
    const mcps = readMcps(parameters)
    const found = grantableMcpItem(mcps, ref)
    if (!found) return null
    const {index, item, policy} = found
    // Opening the table: the other tools keep the whole-server answer (see the rule above).
    const opened =
        !isPerTool(policy) && isMcpPermission(policy.permission)
            ? setNewToolPermission(policy, policy.permission)
            : policy
    const next = mcps.slice()
    // Only the policy changes; every other field of the item stays as saved.
    next[index] = {...item, policy: setToolPermission(opened, ref.toolName, permission)}
    return wrap({...template, mcps: next})
}

// ---------------------------------------------------------------------------
// The approval card's grant: one target per gate
// ---------------------------------------------------------------------------

/** One gate as the approval card holds it. */
export interface ApprovalGateRef {
    toolName: string
    /** The call's arguments, as the model wrote them. */
    input?: unknown
    /** A `run_tool` gate: the integration, configured tool key and account the runner resolved. */
    gatewayTool?: {integration: string; toolKey: string; account?: string}
    /** A user MCP tool: the configured server and the tool name it advertises. */
    mcpTool?: McpToolRef
}

/** The configuration field a gate's own permission lives in. */
export type GrantTarget =
    /** The op's value in the agent's `agenta_tools` entry. */
    | {kind: "agentaToolsEntry"; op: string}
    /** The tool's value in its `gateway_connection` entry's policy. */
    | {kind: "connectionPolicy"; integration: string; account?: string; toolKey: string}
    /** The `permission` of the tool's own entry (legacy gateway, custom function, platform). */
    | {kind: "entryPermission"; toolName: string}
    /** The tool's entry in its `mcps[]` item's `policy.tool_permissions`. */
    | {kind: "mcpPolicy"; server: string; toolName: string}
    /** An allow rule in `harness.permissions`. */
    | {kind: "harnessRule"; pattern: string}

/** One key per field, so a batch writes each field once. */
export function grantTargetKey(target: GrantTarget): string {
    switch (target.kind) {
        case "agentaToolsEntry":
            return `agentaToolsEntry:${target.op}`
        case "connectionPolicy":
            return [
                "connectionPolicy",
                target.integration,
                target.account ?? "",
                target.toolKey,
            ].join("\u0000")
        case "entryPermission":
            return `entryPermission:${target.toolName}`
        case "mcpPolicy":
            return ["mcpPolicy", target.server, target.toolName].join("\u0000")
        case "harnessRule":
            return `harnessRule:${target.pattern}`
    }
}

/**
 * The field that holds `gate`'s own permission, in the order the module header gives, or null when
 * no field can let the gate run unasked.
 *
 * A harness rule is the last resort, and only for a harness tool. A tool we ship (an Agenta tool
 * the agent's entry does not hold, `search_tools`, a `run_tool` with no connection tool, a client
 * tool) and a gateway slug no entry matches carry their own permission at the runner, which
 * outranks any rule, so a rule for them would never apply.
 */
export function findGrantTarget(parameters: unknown, gate: ApprovalGateRef): GrantTarget | null {
    const {toolName} = gate
    if (!isRecord(parameters) || !toolName) return null
    const canonical = canonicalClientToolName(toolName)
    if (CLIENT_TOOL_NAMES.has(canonical)) return null
    // The SDK resolver keeps an explicit `type: "platform"` entry over the `agenta_tools` key
    // for the same op (`_expand_agenta_tools`), so that entry's `permission` is the one read.
    if (hasPlatformEntry(parameters, canonical)) return {kind: "entryPermission", toolName}
    const agenta = findGrantableAgentaTool(parameters, toolName)
    if (agenta) return {kind: "agentaToolsEntry", op: agenta.op}
    const connection = findConnectionTool(parameters, gate)
    if (connection) return {kind: "connectionPolicy", ...connection}
    if (findGrantableTool(parameters, toolName)) return {kind: "entryPermission", toolName}
    const {mcpTool} = gate
    if (mcpTool && isGrantableMcpTool(parameters, mcpTool)) {
        return {kind: "mcpPolicy", server: mcpTool.server, toolName: mcpTool.toolName}
    }
    if (SHIPPED_TOOL_NAMES.has(canonical) || parseGatewayToolSlug(canonical)) return null
    const pattern = gateRulePattern(toolName)
    return pattern ? {kind: "harnessRule", pattern} : null
}

/** Whether the target already lets its tool run unasked; the checkbox would then do nothing. */
export function grantTargetAllowed(parameters: unknown, target: GrantTarget): boolean {
    switch (target.kind) {
        case "agentaToolsEntry":
            return findGrantableAgentaTool(parameters, target.op)?.permission === "allow"
        case "connectionPolicy": {
            const permissions = connectionEntryPermissions(parameters, target)
            return permissions
                ? savedToolPermission(permissions, target.toolKey) === "allow"
                : false
        }
        case "entryPermission":
            return findGrantableTool(parameters, target.toolName)?.permission === "allow"
        case "mcpPolicy": {
            const found = grantableMcpItem(readMcps(parameters), target)
            return found
                ? effectiveToolPermission(found.policy, target.toolName).permission === "allow"
                : false
        }
        case "harnessRule":
            return findGrantableHarnessTool(parameters, target.pattern)?.allowed ?? false
    }
}

/**
 * Return a new `parameters` where the target lets its tool run unasked (`allowed`), or asks again
 * (`!allowed`: `ask` in the same field, or the harness rule removed; a value the field held before
 * the grant is not restored). Null when the target is gone from the configuration.
 */
export function withGrantTargetAllowed(
    parameters: unknown,
    target: GrantTarget,
    allowed: boolean,
): Record<string, unknown> | null {
    const permission = allowed ? "allow" : "ask"
    switch (target.kind) {
        case "agentaToolsEntry":
            return withAgentaToolPermission(parameters, target.op, permission)
        case "connectionPolicy":
            return withConnectionEntryToolPermission(parameters, target, permission)
        case "entryPermission":
            return withToolPermission(parameters, target.toolName, permission)
        case "mcpPolicy":
            return withMcpItemToolPermission(parameters, target, permission)
        case "harnessRule":
            return withHarnessToolAllow(parameters, target.pattern, allowed)
    }
}
