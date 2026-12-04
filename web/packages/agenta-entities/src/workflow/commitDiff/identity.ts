/**
 * Canonical, collision-free identity for an agent-template list item (tool / mcp / skill).
 *
 * Used to match a LIVE item against its COMMITTED counterpart when deciding new/edited/removed —
 * both by the commit-diff classifier and by the config panel's per-row draft indicators. A stable
 * id is preferred (reference slug, function name, platform op, name, embed slug); when an item
 * carries none (e.g. a bare builtin tool `{type:"web_search"}`), it falls back to a POSITIONAL key
 * so two id-less items never collapse onto the same map key (which would silently drop one).
 *
 * Pure and dependency-free so it can be shared across the classifier (`@agenta/entities`) and the
 * config panel (`@agenta/entity-ui`) without pulling in either package's helpers.
 */
export type AgentItemKind = "tool" | "mcp" | "skill"

function isObj(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** The workflow slug an `@ag.embed` reference points at (skills, embedded workflow tools). */
function embedSlug(rec: Record<string, unknown>): string | undefined {
    const embed = isObj(rec["@ag.embed"]) ? rec["@ag.embed"] : undefined
    const refs = embed && isObj(embed["@ag.references"]) ? embed["@ag.references"] : undefined
    if (!refs) return undefined
    const wf = isObj(refs.workflow)
        ? refs.workflow
        : isObj(refs.workflow_revision)
          ? refs.workflow_revision
          : undefined
    return wf && typeof wf.slug === "string" ? wf.slug : undefined
}

/**
 * The change-set key of a `gateway_connection` entry, the same rule the API applies:
 * `gateway_connection:{provider}:{integration}`, plus `:{account}` when the entry names an account.
 */
export function gatewayConnectionItemKey({
    provider,
    integration,
    account,
}: {
    provider: string
    integration: string
    account?: string
}): string {
    const base = `gateway_connection:${provider}:${integration}`
    return account ? `${base}:${account}` : base
}

/** The entry a {@link gatewayConnectionItemKey} names, or null when the key is not one. */
export function parseGatewayConnectionItemKey(
    key: string,
): {provider: string; integration: string; account?: string} | null {
    // Neither an integration slug nor an account name holds a colon.
    const match = /^gateway_connection:([^:]+):([^:]+)(?::([^:]+))?$/.exec(key)
    if (!match) return null
    const [, provider, integration, account] = match
    return account ? {provider, integration, account} : {provider, integration}
}

/**
 * Whether a `tools` list holds a `gateway_connection` entry with no `account` beside another entry
 * of its integration. The API refuses such a list, so the author names the entry before it saves.
 */
export function hasUnnamedGatewayAccount(tools: unknown): boolean {
    if (!Array.isArray(tools)) return false
    const entries = new Map<string, {count: number; unnamed: boolean}>()
    for (const tool of tools) {
        if (!isObj(tool) || tool.type !== "gateway_connection") continue
        const conn = isObj(tool.connection) ? tool.connection : undefined
        if (typeof conn?.provider !== "string" || typeof conn.integration !== "string") continue
        const key = `${conn.provider}:${conn.integration}`
        const seen = entries.get(key) ?? {count: 0, unnamed: false}
        seen.count += 1
        if (typeof tool.account !== "string" || !tool.account) seen.unnamed = true
        entries.set(key, seen)
    }
    return [...entries.values()].some((seen) => seen.count > 1 && seen.unnamed)
}

export function agentItemIdentity(kind: AgentItemKind, item: unknown, index: number): string {
    const rec = isObj(item) ? item : {}
    if (kind === "tool") {
        // Workflow-reference tool — keyed by the slug it targets.
        if (rec.type === "reference" && typeof rec.slug === "string" && rec.slug)
            return `ref:${rec.slug}`
        // Integration entry — keyed by the change-set key the API gives it, so both layers name an
        // entry the same way. One entry per account, so this survives reordering; positional would
        // report a false add and remove when an earlier tool is deleted.
        if (rec.type === "gateway_connection") {
            const conn = isObj(rec.connection) ? rec.connection : undefined
            const provider = typeof conn?.provider === "string" ? conn.provider : ""
            const integration = typeof conn?.integration === "string" ? conn.integration : ""
            const account = typeof rec.account === "string" ? rec.account : undefined
            if (provider && integration)
                return gatewayConnectionItemKey({provider, integration, account})
        }
        // Canonical gateway tool — keyed by its action; positional keys mis-report swaps.
        if (rec.type === "gateway") {
            const integration = typeof rec.integration === "string" ? rec.integration : ""
            const action = typeof rec.action === "string" ? rec.action : ""
            const connection = typeof rec.connection === "string" ? rec.connection : ""
            if (integration && action) {
                const provider =
                    typeof rec.provider === "string" && rec.provider ? rec.provider : "composio"
                return `gateway:${provider}:${integration}:${action}:${connection}`
            }
        }
        // Function / gateway tool — keyed by its function name (wrapped `function.name` or the
        // flat legacy shape `{name, description, parameters}`).
        const fn = isObj(rec.function) ? rec.function : undefined
        if (fn && typeof fn.name === "string" && fn.name) return `fn:${fn.name}`
        if (
            (rec.type === undefined || rec.type === "function") &&
            typeof rec.name === "string" &&
            rec.name
        )
            return `fn:${rec.name}`
        // Platform op tool.
        if (rec.type === "platform" && typeof rec.op === "string" && rec.op)
            return `platform:${rec.op}`
        // Bare builtin (only a `type`) or anything else — positional, so duplicates never collapse.
        return `#${index}`
    }
    if (kind === "skill") {
        const slug = embedSlug(rec)
        if (slug) return `skill:${slug}`
        if (typeof rec.name === "string" && rec.name) return `skill:${rec.name}`
        return `#${index}`
    }
    // mcp
    if (typeof rec.name === "string" && rec.name) return `mcp:${rec.name}`
    return `#${index}`
}
