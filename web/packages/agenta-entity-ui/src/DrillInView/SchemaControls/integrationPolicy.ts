/**
 * The authoring model for one integration's permission policy: the presets (contracts section 10),
 * the four per-tool values, and the derived views the permission drawer shows — the read-only
 * partition, the group rollups, and the stale-key list.
 *
 * A preset is a DISPLAY of the saved shape, never a saved value. Writing one sets
 * `permissions.default` and clears `permissions.tools`; reading one maps the saved shape back.
 * Setting any per-tool value makes the shown preset Custom, because `tools` is no longer empty.
 *
 * The override count is the NUMBER OF SAVED ENTRIES in `tools`, including an entry whose value
 * happens to equal the current default. Counting only entries that differ from the preset would
 * disagree with the Custom label itself, and could show "Custom" with a count of zero.
 *
 * Pure translation only — no React, and nothing here resolves `inherit`. The runner is the only
 * place that computes an effective permission; a second copy of the compiler in TypeScript would
 * read an agent-wide mode this module does not own and the two would drift.
 */
import {createT, type CatalogKey} from "@agenta/i18n"
import permissionsCatalog from "@agenta/i18n/catalogs/entityUi.permissions"

import type {GatewayConnectionPermissions, GatewayPermission} from "./toolUtils"

const t = createT(permissionsCatalog)

export type IntegrationPreset =
    | "always_ask"
    | "ask_writes"
    | "allow_all"
    | "deny_all"
    | "follow_agent"
    | "custom"

/**
 * A preset value the default-permission select can hold, including one a source adds of its own.
 *
 * Both sources offer `follow_agent`. For MCP its saved value is the absence of a policy; for an
 * integration it is an explicit `inherit` default.
 */
export type PermissionPresetValue = IntegrationPreset | "follow_agent"

export interface IntegrationPresetDef {
    value: IntegrationPreset
    /** Label in the drawer's default-permission select. */
    label: string
    /** One-line description under the label in the open menu. */
    help: string
    /** Short label on the integration row in the tools section. */
    rowLabel: string
    /** The `default` this preset saves. Null for Custom, which leaves the default unchanged. */
    permission: GatewayPermission | null
}

type PermissionsKey = CatalogKey<typeof permissionsCatalog>

/** A preset whose texts read the active language each time they are read. */
const presetDef = (
    value: IntegrationPreset,
    keys: {label: PermissionsKey; help: PermissionsKey; rowLabel: PermissionsKey},
    permission: GatewayPermission | null,
): IntegrationPresetDef => ({
    value,
    get label() {
        return t(keys.label)
    },
    get help() {
        return t(keys.help)
    },
    get rowLabel() {
        return t(keys.rowLabel)
    },
    permission,
})

/** Menu order, as the design board fixes it. Custom sits below a divider. */
export const INTEGRATION_PRESETS: IntegrationPresetDef[] = [
    presetDef(
        "always_ask",
        {
            label: "entityUi.permissions.presetAlwaysAsk",
            help: "entityUi.permissions.presetAlwaysAskHelp",
            rowLabel: "entityUi.permissions.presetAlwaysAskRow",
        },
        "ask",
    ),
    // Explicit, not `inherit`: `inherit` defers to the agent-wide mode, and under the `allow`
    // mode new agents get it ran every write with no prompt while this label promised one.
    presetDef(
        "ask_writes",
        {
            label: "entityUi.permissions.presetAskWrites",
            help: "entityUi.permissions.presetAskWritesHelp",
            rowLabel: "entityUi.permissions.presetAskWritesRow",
        },
        "allow_reads",
    ),
    presetDef(
        "allow_all",
        {
            label: "entityUi.permissions.presetAllowAll",
            help: "entityUi.permissions.presetAllowAllHelp",
            rowLabel: "entityUi.permissions.presetAllowAll",
        },
        "allow",
    ),
    presetDef(
        "deny_all",
        {
            label: "entityUi.permissions.presetDenyAll",
            help: "entityUi.permissions.presetDenyAllHelp",
            rowLabel: "entityUi.permissions.presetDenyAllRow",
        },
        "deny",
    ),
    presetDef(
        "follow_agent",
        {
            label: "entityUi.permissions.presetFollowAgent",
            help: "entityUi.permissions.presetFollowAgentHelp",
            rowLabel: "entityUi.permissions.presetFollowAgentRow",
        },
        "inherit",
    ),
    presetDef(
        "custom",
        {
            label: "entityUi.permissions.presetCustom",
            help: "entityUi.permissions.presetCustomHelp",
            rowLabel: "entityUi.permissions.presetCustom",
        },
        null,
    ),
]

/** A newly added integration starts with every tool allowed. */
export const DEFAULT_INTEGRATION_PRESET: IntegrationPreset = "allow_all"

const integrationPresetDef = (preset: IntegrationPreset): IntegrationPresetDef =>
    INTEGRATION_PRESETS.find((def) => def.value === preset) ??
    (INTEGRATION_PRESETS.find(
        (def) => def.value === DEFAULT_INTEGRATION_PRESET,
    ) as IntegrationPresetDef)

/** The policy a newly added integration is saved with. */
export const DEFAULT_INTEGRATION_PERMISSIONS: GatewayConnectionPermissions = {
    default: integrationPresetDef(DEFAULT_INTEGRATION_PRESET).permission ?? "allow",
    tools: {},
}

/** The `default` a preset saves, or null for Custom. */
export const presetPermission = (preset: PermissionPresetValue): GatewayPermission | null =>
    INTEGRATION_PRESETS.find((def) => def.value === preset)?.permission ?? null

/** The permission a new item starts on: `usual` when allowed, else the first allowed one. */
export const startingPermission = (
    usual: GatewayPermission,
    allowed?: readonly GatewayPermission[],
): GatewayPermission => (!allowed?.length || allowed.includes(usual) ? usual : allowed[0])

/** The policy a new integration is saved with, kept within the permissions it may take. */
export const defaultIntegrationPermissions = (
    allowed?: readonly GatewayPermission[],
): GatewayConnectionPermissions => {
    const permission = startingPermission(DEFAULT_INTEGRATION_PERMISSIONS.default, allowed)
    return permission === DEFAULT_INTEGRATION_PERMISSIONS.default
        ? DEFAULT_INTEGRATION_PERMISSIONS
        : {default: permission, tools: {}}
}

/**
 * The permissions a preset saves. Picking a preset CLEARS the per-tool map, which is what returns
 * an integration from Custom to a single rule. Custom is not writable: it is what a non-empty map
 * reads back as, so it returns `current` untouched.
 */
export function presetPermissions(
    preset: IntegrationPreset,
    current: GatewayConnectionPermissions,
): GatewayConnectionPermissions {
    const def = integrationPresetDef(preset)
    if (!def.permission) return current
    return {default: def.permission, tools: {}}
}

export interface ReadPresetResult {
    preset: IntegrationPreset
    /** Saved entries in `tools`. Zero for every preset but Custom. */
    overrideCount: number
}

/** The preset a saved policy reads back as, with its override count. */
export function readIntegrationPreset(permissions: GatewayConnectionPermissions): ReadPresetResult {
    const overrideCount = Object.keys(permissions.tools).length
    if (overrideCount > 0) return {preset: "custom", overrideCount}
    const def = INTEGRATION_PRESETS.find((d) => d.permission === permissions.default)
    return {preset: def?.value ?? DEFAULT_INTEGRATION_PRESET, overrideCount: 0}
}

/** A policy as a row shows it: the preset it reads back as, and the preset's short label with the
 *  override count appended for Custom. Returns both, so a caller never reads the preset twice. */
export function integrationPermissionSummary(permissions: GatewayConnectionPermissions): {
    preset: IntegrationPreset
    label: string
} {
    const {preset, overrideCount} = readIntegrationPreset(permissions)
    const {rowLabel} = integrationPresetDef(preset)
    return {preset, label: preset === "custom" ? `${rowLabel} · ${overrideCount}` : rowLabel}
}

// ---------------------------------------------------------------------------
// Per-tool values and group rollups
// ---------------------------------------------------------------------------

export interface ToolPermissionOption {
    value: GatewayPermission
    label: string
    help: string
}

/**
 * The four per-tool values. "Follow agent policy" is the saved value `inherit`: migration writes it
 * for every legacy tool that carried no explicit permission, so without it a migrated row would
 * hold a value the select cannot show and an author could not restore once they changed it.
 */
/** A per-tool option whose texts read the active language each time they are read. */
const toolOption = (
    value: GatewayPermission,
    label: PermissionsKey,
    help: PermissionsKey,
): ToolPermissionOption => ({
    value,
    get label() {
        return t(label)
    },
    get help() {
        return t(help)
    },
})

export const TOOL_PERMISSION_OPTIONS: ToolPermissionOption[] = [
    toolOption(
        "ask",
        "entityUi.permissions.presetAlwaysAsk",
        "entityUi.permissions.presetAlwaysAskHelp",
    ),
    toolOption("allow", "entityUi.permissions.allow", "entityUi.permissions.toolAllowHelp"),
    toolOption("deny", "entityUi.permissions.deny", "entityUi.permissions.toolDenyHelp"),
    toolOption(
        "inherit",
        "entityUi.permissions.presetFollowAgent",
        "entityUi.permissions.toolInheritHelp",
    ),
]

/** The value saved for one tool: its own entry, else the entry's default. */
export function savedToolPermission(
    permissions: GatewayConnectionPermissions,
    toolKey: string,
): GatewayPermission {
    return permissions.tools[toolKey] ?? permissions.default
}

/**
 * The value a tool row shows. The saved value, except that `allow_reads` is not a per-tool choice:
 * it is shown as what it resolves to for this tool, exactly as the SDK compiler resolves it. A read
 * runs, and a write or a tool with no read-only hint asks.
 */
export function shownToolPermission(
    permissions: GatewayConnectionPermissions,
    tool: Pick<CatalogToolInfo, "key" | "readOnly">,
): GatewayPermission {
    const saved = savedToolPermission(permissions, tool.key)
    if (saved !== "allow_reads") return saved
    return tool.readOnly === true ? "allow" : "ask"
}

/**
 * Set one tool's value, keeping the default and every other tool. The entry is saved even when it
 * equals the current default: the author set it deliberately, it survives a later change of
 * default, and it is what keeps the override count and the Custom label saying the same thing.
 *
 * The one place that per-tool merge is written. Every writer goes through it, so the drawer, the
 * config write-through, and the tests cannot drift apart.
 */
export function mergeToolPermission(
    permissions: GatewayConnectionPermissions,
    toolKey: string,
    permission: GatewayPermission,
): GatewayConnectionPermissions {
    return {default: permissions.default, tools: {...permissions.tools, [toolKey]: permission}}
}

/** One catalog tool, reduced to what the drawer needs. */
export interface CatalogToolInfo {
    key: string
    name?: string
    description?: string
    /** `true` is a read, `false` is a write. Absent means unknown. */
    readOnly?: boolean
    /** The key is saved on the entry but the provider catalog no longer lists it. */
    stale?: boolean
}

/**
 * Whether a tool row should offer its "Show more" toggle.
 *
 * `overflows` is the row's own width measurement, taken only while collapsed. Two rules it cannot
 * supply: a description carrying a NEWLINE hides text no width measurement can see, and a row with
 * no description at all must never offer a toggle — a row reused for the same tool key after the
 * description went away keeps the last measurement, and without this it grew a toggle over nothing.
 */
export function isDescriptionTruncatable(
    description: string | undefined,
    overflows: boolean,
): boolean {
    if (!description) return false
    return description.includes("\n") || overflows
}

export interface ToolPartition {
    readOnly: CatalogToolInfo[]
    write: CatalogToolInfo[]
}

/** Split the catalog into the drawer's two groups. An absent `read_only` flag lands in write. */
export function partitionToolsByAccess(tools: CatalogToolInfo[]): ToolPartition {
    const readOnly: CatalogToolInfo[] = []
    const write: CatalogToolInfo[] = []
    for (const tool of tools) (tool.readOnly === true ? readOnly : write).push(tool)
    return {readOnly, write}
}

/**
 * The catalog the drawer lists: every tool the provider reports, plus a row for every saved key it
 * no longer lists. A key that left the catalog is still an authored intent, so it stays visible and
 * editable, marked stale. Dropping it would hide the intent and the next write would erase it.
 *
 * Call this only with a COMPLETE catalog. Against a half-loaded one, every key not yet fetched
 * would be marked stale.
 */
export function withStaleTools(
    catalog: CatalogToolInfo[],
    permissions: GatewayConnectionPermissions,
): CatalogToolInfo[] {
    const known = new Set(catalog.map((tool) => tool.key))
    const stale = Object.keys(permissions.tools)
        .filter((key) => !known.has(key))
        .map((key) => ({key, stale: true}))
    return [...catalog, ...stale]
}

export type GroupRollup =
    | {kind: "shared"; permission: GatewayPermission}
    | {kind: "mixed"}
    | {kind: "empty"}

/**
 * What a group header summarizes: the SAVED values of the tools inside it, one shared value when
 * they agree and mixed when they do not. Never resolves `inherit`.
 */
export function rollupGroupPermission(
    tools: (string | Pick<CatalogToolInfo, "key" | "readOnly">)[],
    permissions: GatewayConnectionPermissions,
): GroupRollup {
    if (tools.length === 0) return {kind: "empty"}
    let shared: GatewayPermission | null = null
    for (const tool of tools) {
        const value = shownToolPermission(
            permissions,
            typeof tool === "string" ? {key: tool} : tool,
        )
        if (shared === null) shared = value
        else if (shared !== value) return {kind: "mixed"}
    }
    return {kind: "shared", permission: shared as GatewayPermission}
}

const ROLLUP_LABELS: Record<GatewayPermission, PermissionsKey> = {
    inherit: "entityUi.permissions.rollupInherit",
    allow: "entityUi.permissions.rollupAllow",
    ask: "entityUi.permissions.rollupAsk",
    deny: "entityUi.permissions.rollupDeny",
    // Only reachable through a per-tool entry saved outside the drawer: rows resolve it.
    allow_reads: "entityUi.permissions.rollupAllowReads",
}

export function rollupLabel(rollup: GroupRollup): string {
    if (rollup.kind === "mixed") return t("entityUi.permissions.rollupMixed")
    if (rollup.kind === "empty") return ""
    return t(ROLLUP_LABELS[rollup.permission])
}
