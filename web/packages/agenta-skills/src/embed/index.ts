/**
 * Skill embed writer: builds the `@ag.embed` entries of an agent config's `skills` list.
 *
 * Contract (verified against the resolver and `describeSkill`):
 * - Reference LEVEL encodes pin/follow: an ARTIFACT ref (`workflow: {slug, id}`) follows
 *   the head ("latest"); a REVISION ref (`workflow_revision: {slug, version}`) pins.
 * - A SIBLING `name` (and `description`) must ride next to `@ag.embed`: `staticEmbedName`
 *   reads `skill.name` first, and without it every row renders the raw slug.
 * - This module only produces entries; entity-ui's skill views write the list.
 */

export type SkillEmbedMode = "latest" | "pinned"

export interface SkillEmbedTarget {
    /** The skill workflow's slug (registry identity). */
    slug: string
    /** The skill workflow's id — belt-and-braces on a "latest" ref. */
    workflowId?: string
    /** Display name for the config row (sibling key, required for rendering). */
    name: string
    description?: string
    /** "latest" follows the head; "pinned" fixes `version`. */
    mode: SkillEmbedMode
    /** Required when mode is "pinned". */
    version?: string
}

export interface SkillEmbedEntry extends Record<string, unknown> {
    "@ag.embed": {
        "@ag.references": Record<string, Record<string, unknown>>
        /** REQUIRED for skills: without it the resolver inlines the whole revision.data
         * (uri + parameters) and the runner rejects the entry as an invalid SkillTemplate. */
        "@ag.selector": {path: string}
    }
    name: string
    description?: string
}

/** Build the stored entry for one skill reference. */
export function buildSkillEmbedEntry(target: SkillEmbedTarget): SkillEmbedEntry {
    // A pin without a version cannot identify a revision — such a target degrades to
    // follow-latest instead of emitting a dangling reference.
    const pinned = target.mode === "pinned" && target.version != null && target.version !== ""
    const references: Record<string, Record<string, unknown>> = pinned
        ? {
              workflow_revision: {
                  slug: target.slug,
                  version: target.version,
              },
          }
        : {
              workflow: {
                  slug: target.slug,
                  ...(target.workflowId ? {id: target.workflowId} : {}),
              },
          }

    return {
        "@ag.embed": {
            "@ag.references": references,
            "@ag.selector": {path: "parameters.skill"},
        },
        name: target.name,
        ...(target.description ? {description: target.description} : {}),
    }
}
