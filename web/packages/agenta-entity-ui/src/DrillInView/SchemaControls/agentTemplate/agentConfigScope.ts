/**
 * What a container lets the shared config pane show and change, for an agent whose configuration
 * a project may change only in part: the builder. Its code owns the rest (design: approval rules
 * in the agent configuration, decision 8).
 *
 * The container passes the scope on its {@link AgentEditor}, so the sections and every view
 * opened from them read the same scope. Without a scope the pane shows everything, as for any
 * other agent.
 */
import {useContext} from "react"

import type {GatewayPermission} from "../toolUtils"

import {isStaticSkill} from "./itemDescriptors"
import {AgentEditorContext} from "./useAgentConfigWriter"

/** The parts of Advanced (see `advancedParts.ts`). */
export type AdvancedPartKey = "execution" | "agentaTools" | "buildKit"

export interface AgentConfigScope {
    /** The sections shown, by section key; the others are not shown. */
    sections: ReadonlySet<string>
    /** The parts of Advanced shown. */
    advancedParts: ReadonlySet<AdvancedPartKey>
    /**
     * Agenta tools: the list is the keys of the agent's own entry, and each is `allow` or `ask`.
     * No tool can be added or turned off.
     */
    agentaToolsFixed: boolean
    /** A skill that belongs to the agent's code: it shows read-only and cannot be removed. */
    isOwnedSkill: (skill: unknown) => boolean
    /** A drive that belongs to the agent's code: it cannot be changed or removed. */
    isOwnedDrive: (slug: string) => boolean
    /** The permissions an integration or MCP server may take; absent, every permission. */
    allowedPermissions?: readonly GatewayPermission[]
}

/** The builder's code-owned items carry this reserved name prefix (decision 3). */
const BUILDER_OWNED_PREFIX = "builder-"
/** A user never creates a drive slug with this prefix, so the builder's own drives carry it. */
const RESERVED_DRIVE_PREFIX = "__ag__"

const skillName = (skill: unknown): string => {
    const name = (skill as {name?: unknown} | null)?.name
    return typeof name === "string" ? name : ""
}

/** The parts of the builder a project may change (design decision 8). */
export const BUILDER_CONFIG_SCOPE: AgentConfigScope = {
    sections: new Set(["model-harness", "tools", "mcp", "secrets", "skills", "drives", "advanced"]),
    advancedParts: new Set(["agentaTools"]),
    agentaToolsFixed: true,
    isOwnedSkill: (skill) => skillName(skill).startsWith(BUILDER_OWNED_PREFIX),
    isOwnedDrive: (slug) => slug.startsWith(RESERVED_DRIVE_PREFIX),
    // The builder runs for every member, so the server refuses any other permission.
    allowedPermissions: ["ask", "deny"],
}

/** The one place the row, the item drawer and the view decide a skill is read-only. */
export const isReadOnlySkill = (skill: unknown, scope: AgentConfigScope | null | undefined) =>
    isStaticSkill(skill) || Boolean(scope?.isOwnedSkill(skill))

/**
 * The item drawer's lock reads the saved skill it opened, not the draft: a name typed with the
 * reserved prefix must not lock the field being typed in. A new skill has no saved one.
 */
export const isReadOnlyOpenedSkill = (
    editing: {mode: "create" | "edit"; index: number},
    skills: unknown,
    scope: AgentConfigScope | null | undefined,
): boolean =>
    editing.mode === "edit" &&
    Array.isArray(skills) &&
    isReadOnlySkill(skills[editing.index], scope)

/** The scope of the agent on screen, or null when the container sets none. */
export const useAgentConfigScope = (): AgentConfigScope | null =>
    useContext(AgentEditorContext)?.scope ?? null
