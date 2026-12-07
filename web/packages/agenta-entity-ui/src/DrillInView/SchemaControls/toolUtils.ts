/**
 * Tool Utilities
 *
 * Shared constants and types for tool rendering in entity-ui.
 * Contains provider metadata and builtin tool specs for detecting
 * provider-specific tools (OpenAI, Anthropic, Google Gemini).
 */
import type {
    GatewayConnectionToolConfig,
    GatewayPermission as WireGatewayPermission,
    ToolConnection,
} from "@agenta/entities/gatewayTool"
import {asRecord, parseGatewayToolSlug} from "@agenta/shared/utils"

// ============================================================================
// TYPES
// ============================================================================

export interface ToolFunction {
    name?: string
    description?: string
    [k: string]: unknown
}

export type ToolObj = {
    function?: ToolFunction
    [k: string]: unknown
} | null

export interface GatewayToolParsed {
    provider: string
    integration: string
    action: string
    connection: string
}

/** @deprecated alias — use parseGatewayToolSlug (shared) or parseGatewayTool (object-level). */
export const parseGatewayFunctionName = parseGatewayToolSlug

/** Normalized view of a connected-app tool from either encoding; null if it isn't one. */
export interface ParsedGatewayTool {
    provider: string
    integration: string
    action: string
    connection: string
    /** Encoding it was read from — protocol context only; never displayed or persisted. */
    encoding: "canonical" | "legacy"
    /** Per-tool permission when present (top-level on both shapes). */
    permission?: string
}

/** Normalize either encoding of a connected-app tool into one view. */
export function parseGatewayTool(tool: unknown): ParsedGatewayTool | null {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return null
    const t = tool as Record<string, unknown>
    const permission = typeof t.permission === "string" ? t.permission : undefined
    // Canonical discriminated object.
    if (t.type === "gateway") {
        const integration = typeof t.integration === "string" ? t.integration : ""
        const action = typeof t.action === "string" ? t.action : ""
        const connection = typeof t.connection === "string" ? t.connection : ""
        if (!integration || !action || !connection) return null
        const provider = typeof t.provider === "string" && t.provider ? t.provider : "composio"
        return {provider, integration, action, connection, encoding: "canonical", permission}
    }
    // Legacy function-name slug.
    const fn = t.function
    const name = fn && typeof fn === "object" ? (fn as Record<string, unknown>).name : undefined
    const parsed = parseGatewayToolSlug(typeof name === "string" ? name : undefined)
    if (parsed) return {...parsed, encoding: "legacy", permission}
    return null
}

/**
 * A legacy harness built-in entry (`{type: "builtin", name}`). Harness built-ins are always
 * active and are no longer configured, so a saved config that still carries one renders nowhere.
 * Provider built-ins (`{type: "web_search_preview"}`) are a different concept and are excluded.
 */
export function isHarnessBuiltinTool(tool: unknown): boolean {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false
    return (tool as Record<string, unknown>).type === "builtin"
}

// NUL join — a connection slug can contain a dot, so a dotted key is not collision-safe.
const GATEWAY_IDENTITY_SEP = "\u0000"

/** Stable identity for the drawer's added-state, independent of encoding. Excludes
 *  permission (policy, not identity) and encoding. */
export function gatewayToolIdentity(view: ParsedGatewayTool): string {
    return [view.provider, view.integration, view.action, view.connection].join(
        GATEWAY_IDENTITY_SEP,
    )
}

// ============================================================================
// GATEWAY CONNECTION ENTRY (contracts section 1)
// ============================================================================

/**
 * The four values a connection policy holds, for the default and for one tool. Re-exported
 * from the generated client's wire type rather than restated, so a value added backend-side
 * fails to compile here instead of being silently dropped by the parser below.
 */
export type GatewayPermission = WireGatewayPermission

const GATEWAY_PERMISSIONS = new Set<string>([
    "inherit",
    "allow",
    "ask",
    "deny",
    "allow_reads",
] satisfies GatewayPermission[])

export function isGatewayPermission(value: unknown): value is GatewayPermission {
    return typeof value === "string" && GATEWAY_PERMISSIONS.has(value)
}

/** `policy.permissions` of a saved `gateway_connection` entry. */
export interface GatewayConnectionPermissions {
    default: GatewayPermission
    tools: Record<string, GatewayPermission>
}

/** A whole integration the agent reaches through the gateway, with the policy authored for it. */
export interface ParsedGatewayConnection {
    provider: string
    integration: string
    /** The project connection slug the integration runs under. Empty for a "user" entry. */
    connection: string
    /**
     * `"user"`: each person who runs the agent uses their own account, and the entry names no
     * slug (accounts package contract, section 5.1). Absent: the project connection `connection`.
     */
    accountSource?: "user"
    /**
     * The author's name for this entry, which the model passes as `run_tool.account`. Required on
     * every entry of an integration that has several entries; absent on a single entry saved before.
     */
    account?: string
    permissions: GatewayConnectionPermissions
}

/**
 * Names one integration entry: provider, integration and, for an integration with several
 * entries, the account. An entry without an account is named by the first two alone.
 */
export interface GatewayConnectionTarget {
    provider: string
    integration: string
    account?: string
}

/** The account name rule the SDK applies (`GatewayConnectionToolConfig.account`). */
export const GATEWAY_ACCOUNT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/

/**
 * Read a `gateway_connection` entry, or null when the entry is not one. A tool key the provider
 * catalog no longer lists is kept verbatim — it is still an authored intent, and dropping it here
 * would silently rewrite the saved config on the next write.
 *
 * The three routing fields are REQUIRED, exactly as contracts section 1 fixes them. An entry
 * missing one is not repaired into a different entry: it fails to parse, renders as a raw row, and
 * is edited as JSON. The SDK refuses that same shape, so inventing a provider here would only hide
 * the problem until the agent runs. The one exception is the SDK's own: a `"user"` entry has no
 * slug, because each person who runs the agent brings their own account.
 */
export function parseGatewayConnection(tool: unknown): ParsedGatewayConnection | null {
    const entry = asRecord(tool)
    if (!entry || entry.type !== "gateway_connection") return null
    const connection = asRecord(entry.connection)
    if (!connection) return null
    const provider = typeof connection.provider === "string" ? connection.provider : ""
    const integration = typeof connection.integration === "string" ? connection.integration : ""
    const slug = typeof connection.slug === "string" ? connection.slug : ""
    const user = connection.account_source === "user"
    if (!provider || !integration || (!slug && !user)) return null
    const account = typeof entry.account === "string" && entry.account ? entry.account : undefined
    const permissions = asRecord(asRecord(entry.policy)?.permissions)
    const tools: Record<string, GatewayPermission> = {}
    const savedTools = asRecord(permissions?.tools)
    if (savedTools) {
        for (const [key, value] of Object.entries(savedTools)) {
            if (key && isGatewayPermission(value)) tools[key] = value
        }
    }
    return {
        provider,
        integration,
        connection: user ? "" : slug,
        ...(user ? {accountSource: "user" as const} : {}),
        ...(account ? {account} : {}),
        permissions: {
            default: isGatewayPermission(permissions?.default) ? permissions.default : "inherit",
            tools,
        },
    }
}

/** The saved JSON for a connection entry — the reverse of {@link parseGatewayConnection}.
 *  Typed against the generated wire shape, so the writer cannot drift from the SDK model. The
 *  generated client predates `account`, so it is added here until the client is regenerated. */
export function buildGatewayConnectionEntry(
    view: ParsedGatewayConnection,
): GatewayConnectionToolConfig & {type: "gateway_connection"; account?: string} {
    const provider = view.provider as GatewayConnectionToolConfig["connection"]["provider"]
    return {
        // The discriminator the SDK parses on. Fern models the union arm without it.
        type: "gateway_connection",
        ...(view.account ? {account: view.account} : {}),
        // A "user" entry names no slug; the SDK refuses one next to `account_source: "user"`.
        connection: {
            provider,
            integration: view.integration,
            ...(view.accountSource === "user"
                ? {account_source: "user" as const}
                : {slug: view.connection}),
        },
        policy: {
            permissions: {
                default: view.permissions.default,
                tools: {...view.permissions.tools},
            },
        },
    }
}

/** Identity of a connection entry: provider, integration and account, never the slug — picking
 *  another connection for an account edits that entry instead of adding a second one. */
function gatewayConnectionIdentity(target: GatewayConnectionTarget): string {
    return [target.provider, target.integration, target.account ?? ""].join(GATEWAY_IDENTITY_SEP)
}

/** Whether `view` is the entry `target` names: same provider, integration and account. */
function isTargetEntry(view: ParsedGatewayConnection, target: GatewayConnectionTarget): boolean {
    return gatewayConnectionIdentity(view) === gatewayConnectionIdentity(target)
}

/**
 * The project connection an entry points at. A slug is unique only WITHIN a provider and
 * integration, so all three have to match — on the slug alone, a surface showed another
 * integration's connection state as this one's.
 */
export function findTargetConnection(
    connections: ToolConnection[],
    target: GatewayConnectionTarget,
    connectionSlug: string,
): ToolConnection | undefined {
    if (!connectionSlug) return undefined
    return connections.find(
        (connection) =>
            connection.slug === connectionSlug &&
            connection.provider_key === target.provider &&
            connection.integration_key === target.integration,
    )
}

/**
 * Either kind of gateway entry, discriminated. The two saved shapes are disjoint, but reading them
 * as an ordered pair of parsers puts that invariant in every caller: get the order wrong and an
 * entry renders as the other kind. Every consumer that handles both goes through this instead.
 */
export type GatewayEntry =
    | {kind: "connection"; connection: ParsedGatewayConnection}
    | {kind: "action"; action: ParsedGatewayTool}

export function parseGatewayEntry(tool: unknown): GatewayEntry | null {
    const connection = parseGatewayConnection(tool)
    if (connection) return {kind: "connection", connection}
    const action = parseGatewayTool(tool)
    return action ? {kind: "action", action} : null
}

/** Index of the connection entry for `target` in a flat `tools` array, or -1. */
export function findGatewayConnectionIndex(
    tools: unknown[],
    target: GatewayConnectionTarget,
): number {
    return tools.findIndex((tool) => {
        const view = parseGatewayConnection(tool)
        return Boolean(view && isTargetEntry(view, target))
    })
}

/**
 * Apply `view` onto the entry as it was SAVED, rather than rebuilding it from the parsed view.
 * The parser models only the fields this surface edits, so a rebuild would drop anything else the
 * entry carries. Only `account`, `connection` and `policy.permissions` are replaced;
 * `policy.permissions` is replaced whole, because clearing the per-tool map is what picking a
 * preset means.
 */
function applyToSavedEntry(
    saved: Record<string, unknown>,
    view: ParsedGatewayConnection,
): Record<string, unknown> {
    const policy = asRecord(saved.policy) ?? {}
    // The source is either the project connection's slug or each person's own sign-in: one of the
    // two fields, never both (contract section 5.1). The entry's `account` name is a different
    // thing, written from `view.account` below.
    const {
        slug: _slug,
        account_source: _source,
        ...savedConnection
    } = asRecord(saved.connection) ?? {}
    const next: Record<string, unknown> = {
        ...saved,
        type: "gateway_connection",
        connection: {
            ...savedConnection,
            provider: view.provider,
            integration: view.integration,
            ...(view.accountSource === "user" ? {account_source: "user"} : {slug: view.connection}),
        },
        policy: {
            ...policy,
            permissions: {
                default: view.permissions.default,
                tools: {...view.permissions.tools},
            },
        },
    }
    if (view.account) next.account = view.account
    else delete next.account
    return next
}

/**
 * Write `view` into `tools`, REPLACING the entry with the same provider, integration and account,
 * and appending otherwise. A second entry for one integration is valid only when every entry of it
 * has a distinct account: {@link addGatewayConnectionAccount} is the write that keeps that true.
 */
export function upsertGatewayConnection(
    tools: unknown[],
    view: ParsedGatewayConnection,
): unknown[] {
    const index = findGatewayConnectionIndex(tools, view)
    if (index < 0) return [...tools, buildGatewayConnectionEntry(view)]
    const next = tools.slice()
    next[index] = applyToSavedEntry(asRecord(tools[index]) ?? {}, view)
    return next
}

/**
 * One row in the tools section: an integration the agent can reach, gathered across BOTH saved
 * formats. A migrated integration contributes its connection entry; an integration still on the
 * legacy format contributes its per-action entries, which is what puts the legacy badge on the row.
 * A half-migrated integration contributes both — a supported steady state, not only a transient one.
 *
 * A row is one row of the Integrations list, so it is one ENTRY: an integration with two accounts
 * gives two rows. Code that counts or names apps uses {@link distinctIntegrationRows}.
 */
export interface IntegrationRow {
    provider: string
    integration: string
    /** The account the entry names, when the integration has several entries. */
    account?: string
    /** The connection entry, when the row has one. The first, if a saved revision somehow holds
     *  two with one identity — which the SDK refuses, so it is a state to surface, not to serve. */
    entry: ParsedGatewayConnection | null
    /** Positions of the connection entries in the flat `tools` array. More than one is invalid. */
    entryIndices: number[]
    /** Positions of the legacy per-action entries still present. */
    legacyIndices: number[]
    /** Distinct connection slugs across those legacy entries, in first-seen order. */
    legacyConnections: string[]
}

/** Every position an integration occupies in the flat array — what removing it must clear. */
export function integrationRowIndices(row: IntegrationRow): number[] {
    return [...row.entryIndices, ...row.legacyIndices]
}

/**
 * Drop every entry an integration owns: its connection entry and any legacy per-action ones. A
 * revision should hold one connection entry, but if one ever holds two, removing the integration
 * must clear both — otherwise the row returns with a policy the author believes they deleted.
 */
export function removeIntegrationRow(tools: unknown[], row: IntegrationRow): unknown[] {
    const dropped = new Set(integrationRowIndices(row))
    return tools.filter((_, index) => !dropped.has(index))
}

/**
 * Group a flat `tools` array into one row per connection entry (one per account), in first-seen
 * order. Legacy per-action entries join the row of their integration that names no account.
 */
export function buildIntegrationRows(tools: unknown[]): IntegrationRow[] {
    const rows = new Map<string, IntegrationRow>()
    const rowFor = (provider: string, integration: string, account?: string): IntegrationRow => {
        const key = gatewayConnectionIdentity({provider, integration, account})
        let row = rows.get(key)
        if (!row) {
            row = {
                provider,
                integration,
                ...(account ? {account} : {}),
                entry: null,
                entryIndices: [],
                legacyIndices: [],
                legacyConnections: [],
            }
            rows.set(key, row)
        }
        return row
    }
    tools.forEach((tool, index) => {
        const entry = parseGatewayEntry(tool)
        if (!entry) return
        if (entry.kind === "connection") {
            const row = rowFor(
                entry.connection.provider,
                entry.connection.integration,
                entry.connection.account,
            )
            // One entry per provider, integration and account is the rule. Show the first if a
            // saved revision ever breaks it, instead of letting the last one win silently, and
            // keep every position so removing the row clears all of them.
            row.entryIndices.push(index)
            if (!row.entry) row.entry = entry.connection
            return
        }
        const row = rowFor(entry.action.provider, entry.action.integration)
        row.legacyIndices.push(index)
        if (!row.legacyConnections.includes(entry.action.connection))
            row.legacyConnections.push(entry.action.connection)
    })
    return [...rows.values()]
}

/** The row `target` names. Keyed on provider, integration AND account, which is what identifies
 *  an entry — matching on the integration alone would confuse two providers' or accounts' rows. */
export function findIntegrationRow(
    rows: IntegrationRow[],
    target: GatewayConnectionTarget,
): IntegrationRow | undefined {
    const key = gatewayConnectionIdentity(target)
    return rows.find((row) => gatewayConnectionIdentity(row) === key)
}

/** Every row of one integration (its accounts), whatever account `target` names. */
export function integrationRowsOf(
    rows: IntegrationRow[],
    target: Pick<GatewayConnectionTarget, "provider" | "integration">,
): IntegrationRow[] {
    return rows.filter(
        (row) => row.provider === target.provider && row.integration === target.integration,
    )
}

/** One row per integration, the first of each: for summaries that name apps, not accounts. */
export function distinctIntegrationRows(rows: IntegrationRow[]): IntegrationRow[] {
    const seen = new Set<string>()
    return rows.filter((row) => {
        const key = gatewayConnectionIdentity({
            provider: row.provider,
            integration: row.integration,
        })
        if (seen.has(key)) return false
        seen.add(key)
        return true
    })
}

/** "Gmail · work" for an entry with an account, else the app name alone. */
export function integrationRowLabel(name: string, account: string | undefined): string {
    return account ? `${name} · ${account}` : name
}

/** The connection slug a row runs under: the entry's, else the one its legacy entries agree on. */
export function integrationRowConnection(row: IntegrationRow): string | undefined {
    if (row.entry) return row.entry.connection
    return row.legacyConnections.length === 1 ? row.legacyConnections[0] : undefined
}

/**
 * Whose sign-in an integration entry runs under: a project connection, or each person's own. Not
 * the entry's `account` name, which only tells two entries of one integration apart.
 */
export type GatewayConnectionSource =
    | {accountSource: "user"}
    | {accountSource: "agent"; slug: string}

/**
 * Point the entry for `target` at a project connection (writes its slug, drops `account_source`)
 * or at each person's own sign-in (writes `account_source: "user"`, drops the slug). The policy
 * and the account name stay. Returns `tools` when there is no entry.
 */
export function setGatewayConnectionSource(
    tools: unknown[],
    target: GatewayConnectionTarget,
    source: GatewayConnectionSource,
): unknown[] {
    const index = findGatewayConnectionIndex(tools, target)
    if (index < 0) return tools
    const view = parseGatewayConnection(tools[index])
    if (!view) return tools
    const next = tools.slice()
    next[index] = applyToSavedEntry(asRecord(tools[index]) ?? {}, {
        ...view,
        connection: source.accountSource === "agent" ? source.slug : "",
        accountSource: source.accountSource === "user" ? "user" : undefined,
    })
    return next
}

/**
 * Rename the account of the entry `target` names. Returns `tools` when there is no such entry. The
 * caller checks the name first ({@link accountNameProblem}): this write does not refuse one.
 */
export function setGatewayConnectionAccountName(
    tools: unknown[],
    target: GatewayConnectionTarget,
    account: string,
): unknown[] {
    const index = findGatewayConnectionIndex(tools, target)
    if (index < 0) return tools
    const view = parseGatewayConnection(tools[index])
    if (!view) return tools
    const next = tools.slice()
    next[index] = applyToSavedEntry(asRecord(tools[index]) ?? {}, {
        ...view,
        account: account || undefined,
    })
    return next
}

/** `permissions` with each value outside `allowed` set to the first allowed one. */
export function clampGatewayPermissions(
    permissions: GatewayConnectionPermissions,
    allowed?: readonly GatewayPermission[],
): GatewayConnectionPermissions {
    if (!allowed?.length) return permissions
    const clamp = (value: GatewayPermission) => (allowed.includes(value) ? value : allowed[0])
    return {
        default: clamp(permissions.default),
        tools: Object.fromEntries(
            Object.entries(permissions.tools).map(([tool, value]) => [tool, clamp(value)]),
        ),
    }
}

/**
 * Add another account of an integration the agent already has: append `view`, which names its own
 * account, and give the existing entry that names none the account `existingAccount`. Once an
 * integration has two entries, every entry needs an account. A per-person entry has no connection
 * name to take one from, so the caller passes none and the author names it in its view.
 * Naming the existing entry changes it, so its permissions must then be within `allowed`.
 */
export function addGatewayConnectionAccount(
    tools: unknown[],
    view: ParsedGatewayConnection,
    existingAccount?: string,
    allowed?: readonly GatewayPermission[],
): unknown[] {
    const next = tools.map((tool) => {
        const saved = parseGatewayConnection(tool)
        if (
            !existingAccount ||
            !saved ||
            saved.account ||
            saved.provider !== view.provider ||
            saved.integration !== view.integration
        )
            return tool
        return applyToSavedEntry(asRecord(tool) ?? {}, {
            ...saved,
            account: existingAccount,
            permissions: clampGatewayPermissions(saved.permissions, allowed),
        })
    })
    return [...next, buildGatewayConnectionEntry(view)]
}

/** What is wrong with an account name, or null: empty, outside the pattern, or already used. */
export type AccountNameProblem = "required" | "invalid" | "taken"

export function accountNameProblem(
    name: string,
    taken: readonly string[],
): AccountNameProblem | null {
    if (!name) return "required"
    if (!GATEWAY_ACCOUNT_PATTERN.test(name)) return "invalid"
    return taken.includes(name) ? "taken" : null
}

/**
 * The account name a connection's name suggests: the words in its last parentheses when it has
 * them ("Gmail (secondary)" gives `secondary`), else the whole name, lower case, with every other
 * character run turned into `-`. Empty when nothing usable is left.
 */
export function accountNameFromConnection(connectionName: string): string {
    const inParentheses = /\(([^()]*)\)\s*$/.exec(connectionName)?.[1]
    const source = inParentheses?.trim() ? inParentheses : connectionName
    const slug = source
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^[^a-z0-9]+/, "")
    return trimTrailingDashes(trimTrailingDashes(slug).slice(0, 32))
}

// A loop, not `/-+$/`: that pattern backtracks in quadratic time on a long run of dashes.
function trimTrailingDashes(value: string): string {
    let end = value.length
    while (end > 0 && value[end - 1] === "-") end--
    return value.slice(0, end)
}

/** `name`, or `name-2`, `name-3`, ... : the first that no entry in `taken` uses. */
export function uniqueAccountName(name: string, taken: readonly string[]): string {
    if (!name || !taken.includes(name)) return name
    for (let n = 2; ; n++) {
        const suffix = `-${n}`
        const candidate = `${name.slice(0, 32 - suffix.length)}${suffix}`
        if (!taken.includes(candidate)) return candidate
    }
}

/**
 * The names a second account of an integration starts with. `existingAccount` is for the entry
 * that names no account yet, from its own connection's name; a per-person entry has none, so it
 * gets no name here. `account` is for the new entry, from `newConnection`'s name, or empty for a
 * per-person entry (`newConnection` null), which the author names. Each name is made unique among
 * the integration's names; a name that leaves nothing falls back to the connection slug.
 */
export function secondAccountNames(
    rows: readonly IntegrationRow[],
    connectionNameOf: (slug: string) => string | undefined,
    newConnection: {slug: string; name?: string | null} | null,
): {account: string; existingAccount?: string} {
    const fromConnection = (slug: string, name?: string | null) =>
        accountNameFromConnection(name ?? "") || accountNameFromConnection(slug)
    const taken = rows.flatMap((row) => (row.account ? [row.account] : []))
    const unnamed = rows.find(
        (row) => row.entry && !row.account && row.entry.accountSource !== "user",
    )?.entry
    const existingAccount = unnamed
        ? uniqueAccountName(
              fromConnection(unnamed.connection, connectionNameOf(unnamed.connection)),
              taken,
          ) || undefined
        : undefined
    const account = newConnection
        ? uniqueAccountName(fromConnection(newConnection.slug, newConnection.name), [
              ...taken,
              ...(existingAccount ? [existingAccount] : []),
          ])
        : ""
    return existingAccount ? {account, existingAccount} : {account}
}

/** Replace the permission object of the entry for `target`. Returns `tools` when there is none. */
export function setGatewayConnectionPermissions(
    tools: unknown[],
    target: GatewayConnectionTarget,
    permissions: GatewayConnectionPermissions,
): unknown[] {
    const index = findGatewayConnectionIndex(tools, target)
    if (index < 0) return tools
    const view = parseGatewayConnection(tools[index])
    if (!view) return tools
    const next = tools.slice()
    // Apply, never rebuild: the parser models only the fields this surface edits.
    next[index] = applyToSavedEntry(asRecord(tools[index]) ?? {}, {...view, permissions})
    return next
}

// ============================================================================
// PROVIDER METADATA
// ============================================================================

export const TOOL_PROVIDERS_META: Record<string, {label: string; iconKey?: string}> = {
    openai: {label: "OpenAI", iconKey: "OpenAI"},
    anthropic: {label: "Anthropic", iconKey: "Anthropic"},
    google: {label: "Google Gemini", iconKey: "Google Gemini"},
}

// ============================================================================
// BUILTIN TOOL SPECS
// ============================================================================

/**
 * Provider-organized reference for matching builtin tools.
 * Each provider maps tool codes to arrays of payload patterns.
 *
 * Matching priority:
 * 1. `type` field (most specific, e.g., "web_search_preview")
 * 2. `name` field (e.g., "bash")
 * 3. Single unique provider key (e.g., Google's {code_execution: {}})
 */
export const TOOL_SPECS: Record<string, Record<string, Record<string, unknown>[]>> = {
    openai: {
        web_search: [{type: "web_search_preview"}],
        file_search: [
            {
                type: "file_search",
                vector_store_ids: ["vs_SET_VECTOR_STORE_ID"],
                max_num_results: 10,
            },
        ],
    },
    anthropic: {
        bash_scripting: [{type: "bash_20250124", name: "bash"}],
        web_search: [{type: "web_search_20250305", name: "web_search"}],
    },
    google: {
        code_execution: [{code_execution: {}}],
        web_search: [{googleSearch: {}}],
    },
}
