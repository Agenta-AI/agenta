/**
 * What a container lets the shared config pane show and change, for an agent whose configuration
 * a project may change only in part: the builder. Its code owns the rest (design: approval rules
 * in the agent configuration, decision 8).
 *
 * The container passes the limits on its {@link AgentEditor}, so the sections and every view
 * opened from them read the same limits. Without limits the pane shows everything, as for any
 * other agent.
 */
import {useContext} from "react"

import {isStaticSkill} from "./itemDescriptors"
import {AgentEditorContext} from "./useAgentConfigWriter"

/** The parts of Advanced (see `advancedParts.ts`). */
export type AdvancedPartKey = "execution" | "agentaTools" | "buildKit"

export interface AgentConfigLimits {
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
    ownedSkill: (skill: unknown) => boolean
}

/** The builder's code-owned items carry this reserved name prefix (decision 3). */
const BUILDER_OWNED_PREFIX = "builder-"

const skillName = (skill: unknown): string => {
    const name = (skill as {name?: unknown} | null)?.name
    return typeof name === "string" ? name : ""
}

/**
 * The builder: Model, Integrations, MCP servers, Secrets and Skills, and Advanced with only its
 * Agenta tools part. Its own skills (`builder-learning`, `builder-manage-project-agents`) are
 * read-only.
 */
export const BUILDER_CONFIG_LIMITS: AgentConfigLimits = {
    sections: new Set(["model-harness", "tools", "mcp", "secrets", "skills", "advanced"]),
    advancedParts: new Set(["agentaTools"]),
    agentaToolsFixed: true,
    ownedSkill: (skill) => skillName(skill).startsWith(BUILDER_OWNED_PREFIX),
}

/**
 * Whether a skill shows read-only: a static (Agenta-owned) skill, or one the agent's code owns
 * (the builder's own). The one place this is decided for the row, the item drawer and the view.
 */
export const isReadOnlySkill = (skill: unknown, limits: AgentConfigLimits | null | undefined) =>
    isStaticSkill(skill) || Boolean(limits?.ownedSkill(skill))

/** The limits of the agent on screen, or null when the container sets none. */
export const useAgentConfigLimits = (): AgentConfigLimits | null =>
    useContext(AgentEditorContext)?.limits ?? null
