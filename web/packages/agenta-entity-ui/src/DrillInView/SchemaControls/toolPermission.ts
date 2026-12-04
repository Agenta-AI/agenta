/**
 * toolPermission — find the configuration field that holds a runtime tool gate's own permission,
 * and set it.
 *
 * The approval card's "Always auto-approve" writes `allow` into that field (config write-through:
 * the run reads the draft config, so the change takes effect on the in-flight resume and every
 * future run; auto-save carries it to triggers). The gate's name is canonicalized first
 * (`canonicalClientToolName`), so Pi, Claude and Codex resolve one tool to one field. In order:
 *
 *  1. an Agenta tool: a key of the agent's own `agenta_tools` entry → that key's value;
 *  2. a gateway tool: a `run_tool` call → the tool's value in its `gateway_connection` policy, or
 *     a legacy gateway entry → its `permission`;
 *  3. a custom function tool or a `type: "platform"` entry → its `permission`;
 *  4. a harness tool (`bash`, `Write`, ...) → an allow rule in `harness.permissions`.
 *
 * Client tools ask for input, not for approval, and never match. MCP tools never match yet: the
 * approval does not carry the server and the server's own tool name.
 *
 * The matcher mirrors the runtime wire name: a gateway gate arrives as the slug
 * `tools__{provider}__{integration}__{action}__{connection}` (see `parseGatewayToolName`), and a
 * custom function tool arrives as its bare `function.name`.
 */
import {readAgentaTools, writeAgentaTools} from "@agenta/entities/workflow/agentaTools"
import {canonicalClientToolName, CLIENT_TOOL_NAMES} from "@agenta/shared/clientTools"
import {parseGatewayToolSlug} from "@agenta/shared/utils"

import {mergeToolPermission, savedToolPermission} from "./integrationPolicy"
import {PI_BUILTIN_RULE_NAMES} from "./piPermissions"
import {
    findGatewayConnectionIndex,
    parseGatewayConnection,
    setGatewayConnectionPermissions,
    type GatewayConnectionPermissions,
    type GatewayConnectionTarget,
    type GatewayPermission,
    parseGatewayTool,
} from "./toolUtils"

/** A legacy per-tool entry's `permission`. The connection policy's values minus `inherit` and
 *  `allow_reads`, which only a `gateway_connection` entry can hold. */
export type ToolPermission = Exclude<GatewayPermission, "inherit" | "allow_reads">

const isRecord = (v: unknown): v is Record<string, unknown> =>
    Boolean(v && typeof v === "object" && !Array.isArray(v))

const asPermission = (v: unknown): ToolPermission | undefined =>
    v === "allow" || v === "ask" || v === "deny" ? v : undefined

export interface TemplateLocation {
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

export interface GrantableTool {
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
 *    such a rule would silently never take effect, and Codex's `mcp.` names fare no better. MCP
 *    tools get their own path later (the server's `policy.tool_permissions`).
 */
export function gateRulePattern(toolName: string): string | null {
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

export interface GrantableHarnessTool {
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
export function findGrantableHarnessTool(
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
export function withHarnessToolAllow(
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
        next.allow = lists.allow.filter((rule) => !ruleCoversPattern(rule, pattern))
    }
    return wrap({...template, harness: {...harness, permissions: next}})
}

/**
 * Find the grantable `tools[]` entry for a gate, or `null` when the gate is not a per-tool-config
 * tool (an Agenta tool, a builtin, MCP, a reference, or an unknown name).
 */
export function findGrantableTool(parameters: unknown, toolName: string): GrantableTool | null {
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
export function withToolPermission(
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

// ---------------------------------------------------------------------------
// The connection policy: an integration's `gateway_connection` entry
// ---------------------------------------------------------------------------
//
// A connection entry governs a whole integration, so it is addressed by provider and integration
// rather than by a runtime gate name. These are the `parameters`-level counterparts of the array
// operations in `toolUtils`, for a caller that holds a whole parameters object — the approval card
// path, the way `withToolPermission` above serves it. The permission drawer edits the agent
// template directly and goes through `useAgentTools` instead; both end at the same pure operation,
// so there is one implementation of the write.

function readTools(parameters: unknown): unknown[] {
    if (!isRecord(parameters)) return []
    const {template} = locateTemplate(parameters)
    return Array.isArray(template.tools) ? (template.tools as unknown[]) : []
}

/** The saved policy of an integration's connection entry, or null when it has none. */
export function readConnectionPermissions(
    parameters: unknown,
    target: GatewayConnectionTarget,
): GatewayConnectionPermissions | null {
    const tools = readTools(parameters)
    const i = findGatewayConnectionIndex(tools, target)
    if (i < 0) return null
    return parseGatewayConnection(tools[i])?.permissions ?? null
}

/** Return a new `parameters` whose connection entry carries `permissions`, or null when the
 *  integration has no entry, so the caller leaves the config untouched. */
export function withConnectionPermissions(
    parameters: unknown,
    target: GatewayConnectionTarget,
    permissions: GatewayConnectionPermissions,
): Record<string, unknown> | null {
    if (!isRecord(parameters)) return null
    const {template, wrap} = locateTemplate(parameters)
    const tools = Array.isArray(template.tools) ? (template.tools as unknown[]) : []
    if (findGatewayConnectionIndex(tools, target) < 0) return null
    return wrap({...template, tools: setGatewayConnectionPermissions(tools, target, permissions)})
}

/**
 * Set one tool's permission on an integration's connection entry. The entry is saved even when its
 * value equals the current default: the author set it deliberately, and it survives a later change
 * of default. That redundancy is intended — it is also what keeps the override count and the Custom
 * label saying the same thing.
 */
export function withConnectionToolPermission(
    parameters: unknown,
    target: GatewayConnectionTarget,
    toolKey: string,
    permission: GatewayPermission,
): Record<string, unknown> | null {
    if (!toolKey) return null
    const current = readConnectionPermissions(parameters, target)
    if (!current) return null
    return withConnectionPermissions(
        parameters,
        target,
        mergeToolPermission(current, toolKey, permission),
    )
}

// ---------------------------------------------------------------------------
// Agenta tools: the agent's own `agenta_tools` entry
// ---------------------------------------------------------------------------

/** The value an Agenta tool holds in the agent's `agenta_tools` entry. */
export type AgentaToolPermission = "allow" | "ask"

/** The gate's op and its value, when the op is a key of the agent's own `agenta_tools` entry. */
export function findGrantableAgentaTool(
    parameters: unknown,
    toolName: string,
): {op: string; permission: AgentaToolPermission} | null {
    const map = readAgentaTools(readTools(parameters))
    if (!map) return null
    const op = canonicalClientToolName(toolName)
    return Object.hasOwn(map, op) ? {op, permission: map[op]} : null
}

/** Return a new `parameters` with `op` set to `permission` in the `agenta_tools` entry, or null
 *  when the op is not a key of the entry, so a tool the agent does not have is never turned on. */
export function withAgentaToolPermission(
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
// configures. The gate is `run_tool`, and its input names the integration, the tool key and, for an
// integration with several accounts, the account (runner `planGatewayRun`). The entry is chosen the
// way the runner chooses it.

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

/**
 * The configured key a `run_tool` call names. The model may pass the catalog key
 * (`GET_MAX_ITEM_ID`) or the action id that prefixes the integration
 * (`HACKERNEWS_GET_MAX_ITEM_ID`); the runner reads both as the same key. Without the catalog, the
 * prefixed form is taken as the key only when the entry does not already hold the stripped one.
 */
function connectionToolKey(saved: Record<string, unknown>, integration: string, tool: string) {
    if (Object.hasOwn(saved, tool)) return tool
    const prefix = `${integration.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_`
    if (!tool.toUpperCase().startsWith(prefix)) return tool
    const key = tool.slice(prefix.length)
    return Object.hasOwn(saved, key) ? key : tool
}

function findConnectionTool(
    parameters: unknown,
    toolName: string,
    input: unknown,
): (ConnectionToolRef & {permissions: GatewayConnectionPermissions}) | null {
    if (canonicalClientToolName(toolName) !== GATEWAY_RUN_TOOL || !isRecord(input)) return null
    const integration = nonEmpty(input.integration)
    const tool = nonEmpty(input.tool)
    if (!integration || !tool) return null
    const account = input.account == null ? undefined : nonEmpty(input.account)
    if (input.account != null && !account) return null
    const tools = readTools(parameters)
    const index = connectionEntryIndex(tools, integration, account)
    if (index < 0) return null
    const permissions = parseGatewayConnection(tools[index])?.permissions
    if (!permissions) return null
    return {
        integration,
        ...(account ? {account} : {}),
        toolKey: connectionToolKey(permissions.tools, integration, tool),
        permissions,
    }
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
// The approval card's grant: one target per gate
// ---------------------------------------------------------------------------

/** One gate as the approval card holds it. */
export interface ApprovalGateRef {
    toolName: string
    /** The call's arguments; a `run_tool` gate names its integration tool here. */
    input?: unknown
}

/** The configuration field a gate's own permission lives in. */
export type GrantTarget =
    | {kind: "agenta"; op: string}
    | {kind: "connection"; integration: string; account?: string; toolKey: string}
    | {kind: "tool"; toolName: string}
    | {kind: "harness"; pattern: string}

/** One key per field, so a batch writes each field once. */
export function grantTargetKey(target: GrantTarget): string {
    switch (target.kind) {
        case "agenta":
            return `agenta:${target.op}`
        case "connection":
            return ["connection", target.integration, target.account ?? "", target.toolKey].join(
                "\u0000",
            )
        case "tool":
            return `tool:${target.toolName}`
        case "harness":
            return `harness:${target.pattern}`
    }
}

/**
 * The field that holds `gate`'s own permission, in the order the module header gives, or null when
 * no field can let the gate run unasked (a client tool, an MCP tool, an Agenta tool the agent's
 * entry does not hold).
 */
export function findGrantTarget(parameters: unknown, gate: ApprovalGateRef): GrantTarget | null {
    const {toolName} = gate
    if (!isRecord(parameters) || !toolName) return null
    if (CLIENT_TOOL_NAMES.has(canonicalClientToolName(toolName))) return null
    const agenta = findGrantableAgentaTool(parameters, toolName)
    if (agenta) return {kind: "agenta", op: agenta.op}
    const connection = findConnectionTool(parameters, toolName, gate.input)
    if (connection) {
        const {permissions: _permissions, ...ref} = connection
        return {kind: "connection", ...ref}
    }
    // `run_tool` itself carries `allow`; only its integration tool's policy decides. With no
    // entry for that tool, no field can let it run unasked.
    if (canonicalClientToolName(toolName) === GATEWAY_RUN_TOOL) return null
    if (findGrantableTool(parameters, toolName)) return {kind: "tool", toolName}
    const pattern = gateRulePattern(toolName)
    return pattern ? {kind: "harness", pattern} : null
}

/** Whether the target already lets its tool run unasked; the checkbox would then do nothing. */
export function grantTargetAllowed(parameters: unknown, target: GrantTarget): boolean {
    switch (target.kind) {
        case "agenta":
            return findGrantableAgentaTool(parameters, target.op)?.permission === "allow"
        case "connection": {
            const tools = readTools(parameters)
            const index = connectionEntryIndex(tools, target.integration, target.account)
            const permissions = index < 0 ? null : parseGatewayConnection(tools[index])?.permissions
            return permissions
                ? savedToolPermission(permissions, target.toolKey) === "allow"
                : false
        }
        case "tool":
            return findGrantableTool(parameters, target.toolName)?.permission === "allow"
        case "harness":
            return findGrantableHarnessTool(parameters, target.pattern)?.allowed ?? false
    }
}

/**
 * Return a new `parameters` where the target lets its tool run unasked (`allowed`), or asks again
 * (`!allowed`, the exact inverse). Null when the target is gone from the configuration.
 */
export function withGrantTarget(
    parameters: unknown,
    target: GrantTarget,
    allowed: boolean,
): Record<string, unknown> | null {
    const permission = allowed ? "allow" : "ask"
    switch (target.kind) {
        case "agenta":
            return withAgentaToolPermission(parameters, target.op, permission)
        case "connection":
            return withConnectionEntryToolPermission(parameters, target, permission)
        case "tool":
            return withToolPermission(parameters, target.toolName, permission)
        case "harness":
            return withHarnessToolAllow(parameters, target.pattern, allowed)
    }
}
