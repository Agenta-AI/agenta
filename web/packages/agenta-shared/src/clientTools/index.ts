/**
 * The client-tool contract (#4920): the descriptors both halves key off, and the prop shape a
 * widget receives.
 *
 * The WIDGET types live in this leaf package, not beside the dispatcher in @agenta/chat, because
 * the dispatcher reaches the widgets in @agenta/entity-ui by VALUE. If the widget package also
 * needed @agenta/chat for these types, the two packages would depend on each other, pnpm would
 * materialize that as an endless symlink chain in node_modules, and webpack's context-directory
 * hashing would walk it forever (see the note on `@agenta/chat` in this package's README-level
 * layering rule, and the workspace-graph contract test in tests/unit/workspaceGraph.test.ts).
 * @agenta/chat re-exports every type below from `@agenta/chat/skin`, so hosts and skins keep
 * importing them from there.
 */
import type {ComponentType} from "react"

import type {ToolUIPart} from "ai"

export const CLIENT_TOOL_DESCRIPTORS = {
    secret: {toolName: "request_secret", renderKind: "secret"},
    connection: {toolName: "request_connection", renderKind: "connect"},
    elicitation: {toolName: "request_input", renderKind: "elicitation"},
} as const

export const CLIENT_TOOL_NAMES: ReadonlySet<string> = new Set(
    Object.values(CLIENT_TOOL_DESCRIPTORS).map(({toolName}) => toolName),
)

/**
 * The tools we ship, by their bare name: the SDK's platform ops (`platform/op_catalog.py`), the
 * builder's own ops, the two gateway tools and the client tools. A bare name is ours only if
 * listed: a reference tool carries the user's own workflow name. Readers: the tool display (our
 * wording), the approval card's grant (no harness rule for one of ours), and the `/` palette (never
 * hinted at by a person).
 */
export const PLATFORM_TOOL_NAMES: ReadonlySet<string> = new Set([
    "annotate_trace",
    "apply_skill_update",
    "cancel_session",
    "check_skill_updates",
    "commit_revision",
    "create_agent",
    "create_agent_schedule",
    "create_agent_subscription",
    "create_app",
    "create_drive",
    "create_schedule",
    "create_subscription",
    "discover_tools",
    "discover_triggers",
    "edit_agent_config",
    "get_current_session",
    "list_agent_drives",
    "list_agents",
    "list_channel_destinations",
    "list_connections",
    "list_deliveries",
    "list_drives",
    "list_schedules",
    "list_sessions",
    "list_starters",
    "list_subscriptions",
    "pause_schedule",
    "pause_subscription",
    "query_spans",
    "query_workflows",
    "read_agent_config",
    "read_channel_messages",
    "read_config",
    "read_drive",
    "read_session",
    "read_session_spans",
    "read_skill",
    "remove_schedule",
    "remove_subscription",
    "rename_agent",
    "rename_session",
    "request_connection",
    "request_input",
    "request_secret",
    "resume_schedule",
    "resume_subscription",
    "run_tool",
    "search_channel_messages",
    "search_skills",
    "search_tools",
    "send_channel_message",
    "send_session_message",
    "start_session",
    "suggest_next_steps",
    "test_run",
    "test_subscription",
    "update_schedule",
    "update_skill",
    "update_subscription",
    "validate_template",
    "wait_for_sessions",
    "write_agent_file",
    "write_drive",
])

/** The MCP server we expose our own platform tools through. */
export const INTERNAL_MCP_SERVER = "agenta-tools"

/** How each harness wraps a tool of that server: Claude `mcp__<server>__`, Codex `mcp.<server>.`
 * (runner `client-tools.ts` strips the same two). */
const INTERNAL_MCP_PREFIXES = [`mcp__${INTERNAL_MCP_SERVER}__`, `mcp.${INTERNAL_MCP_SERVER}.`]

/** Our slug namespace. Unstripped, `__ag__request_input` never matches a `byToolName` registry. */
export const INTERNAL_SLUG_PREFIX = "__ag__"

/**
 * The platform tool name behind a harness wrapper.
 *
 * Pi sends `request_input`; Claude exposes the same tool over MCP and sends
 * `mcp__agenta-tools__request_input`, Codex `mcp.agenta-tools.request_input`, and our own catalog
 * slugs it `__ag__request_input`. Anything keyed BY tool name must key on this, or one call behaves
 * differently depending on the harness.
 *
 * Lives in this leaf package so `@agenta/playground` and `@agenta/chat` can both key on it without
 * either importing the other. @agenta/chat re-exports it as `canonicalToolName`.
 *
 * Only OUR server is unwrapped, so a third-party MCP tool keeps its full name and can never collide
 * with a platform tool of the same bare name. NOT for permission rules: those must match the wire
 * name verbatim (see `useAlwaysAllowTool`).
 */
export const canonicalClientToolName = (raw: string): string => {
    for (const prefix of [...INTERNAL_MCP_PREFIXES, INTERNAL_SLUG_PREFIX]) {
        if (raw.startsWith(prefix)) return raw.slice(prefix.length) || raw
    }
    return raw
}

const CLIENT_TOOL_INTERACTION_ENDED_KEY = "agenta_interaction_ended"

// Marks a terminal row with no saved answer, which is neither an answer nor an abandonment.
// Frozen: replay assigns it as a part's `output`, so a mutable singleton would alias every card.
export const CLIENT_TOOL_INTERACTION_ENDED_OUTPUT = Object.freeze({
    [CLIENT_TOOL_INTERACTION_ENDED_KEY]: true,
})

export function isInteractionEndedOutput(output: unknown): boolean {
    return (
        typeof output === "object" &&
        output !== null &&
        !Array.isArray(output) &&
        (output as Record<string, unknown>)[CLIENT_TOOL_INTERACTION_ENDED_KEY] === true
    )
}

/**
 * Normalised view of a tool part a client-tool widget reads, mirroring OSS's `ClientToolMeta`
 * (`clientTools/types.ts`). Structural (no `ai` dependency beyond the raw part) so a skin widget
 * and the resolvers agree on one shape.
 */
export interface ClientToolMeta {
    toolCallId: string
    toolName: string
    /** The `render.kind` hint (from a sibling `data-render` part), checked before `toolName`. */
    renderKind?: string
    state: string
    input: unknown
    output: unknown
    /** A result already settled it (`output-available`/`output-error`). */
    settled: boolean
    /** The raw part, for widgets that need fields beyond the normalised view. */
    part: ToolUIPart
}

/**
 * Settle the parked part. Mirrors OSS `SettleClientTool`: exactly one of `output`/`errorText`.
 * A host may resolve `false` when the write did not land and the part is still parked.
 */
export interface SettleClientTool {
    (args: {output: Record<string, unknown>}): void | boolean | Promise<void | boolean>
    (args: {errorText: string}): void | boolean | Promise<void | boolean>
}

/** The settled connect call's reference shape (what the runner re-resolves against). */
export interface ConnectOutput {
    connected?: boolean
    integration?: string
    slug?: string
    /**
     * `"declined" | "cancelled" | "timeout"` for the three expected non-error terminal states, or
     * the actual failure message when the create call itself errored.
     */
    reason?: string
}

/** The parked call's integration key and connection slug, read the one way every surface reads
 * them: the call may pin a slug; otherwise it defaults to the integration key. */
export const connectRequestRefs = (input: unknown): {integration: string; slug: string} => {
    const record = (input ?? {}) as Record<string, unknown>
    const integration = typeof record.integration === "string" ? record.integration : ""
    const slug =
        typeof record.slug === "string" && record.slug ? record.slug : integration || "default"
    return {integration, slug}
}

/**
 * The "Not now" output: a structured refusal (NOT an error), so the run resumes and the agent can
 * respond gracefully or offer an alternative. Distinct from "cancelled" (abandoned popup) so the
 * agent can tell an explicit decline from a mishap. Shared by the card's own button and the dock's
 * host-driven dismiss (a chat message sent over the request), so both settle identically.
 */
export const declinedConnectOutput = (input: unknown): ConnectOutput => ({
    connected: false,
    ...connectRequestRefs(input),
    reason: "declined",
})

/** Props every client-tool widget receives — mirrors OSS `ClientToolHandlerProps`. */
export interface ClientToolWidgetProps {
    meta: ClientToolMeta
    /** Settle the part (resumes the run). No-op once already settled. */
    settle: SettleClientTool
    /**
     * Display label of the tool that parked this request ("Asked by …"), or null for a platform
     * client tool whose own chrome already says who asks. Resolved by the DISPATCHER and passed
     * down, because the tool-display store lives in @agenta/chat: a widget that resolved it itself
     * would have to import @agenta/chat back, and that is the package cycle this whole contract
     * exists to prevent.
     */
    askerLabel?: string | null
    /** An earlier part in this turn already auto-settled as a degradation; the widget should park
     * (visible notice, no auto-settle) instead of looping. */
    degradedEarlierInTurn?: boolean
    /** The host draws the tool's own mark beside the row (a timeline node), so the widget renders
     * its sentence without an icon of its own, in the host's row type. */
    bare?: boolean
}

/**
 * What the clientTools registry stores per entry: a bare component (see `byRenderKind`/`byToolName`
 * in @agenta/entity-ui's `clientTools/registry.tsx`, both `Record<string, ClientToolWidget>` — no
 * separate per-entry metadata; "meta" only exists as the `meta: ClientToolMeta` prop the component
 * receives, captured above in `ClientToolWidgetProps`).
 */
export type ClientToolWidget = ComponentType<ClientToolWidgetProps>
