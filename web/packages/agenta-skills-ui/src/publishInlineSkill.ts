import {createT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {projectIdAtom} from "@agenta/shared/state"
import {buildSkillEmbedEntry, createSkillWorkflow, skillContentSchema} from "@agenta/skills"
import {invalidateSkillsListCache} from "@agenta/skills/state"
import {getDefaultStore} from "jotai"

import {refusalOf} from "./refusal"

const tNow = createT(skillsEditorCatalog)

export type PublishOutcome =
    /** The `@ag.embed` entry that takes the agent-only skill's place. */
    | {kind: "published"; entry: Record<string, unknown>}
    | {kind: "refused"; reason: string}
    | {kind: "failed"}

/** Stores an agent-only skill in the registry. */
export async function publishInlineSkill(skill: Record<string, unknown>): Promise<PublishOutcome> {
    const parsed = skillContentSchema.safeParse(skill)
    if (!parsed.success)
        return {
            kind: "refused",
            reason: tNow("skills.editor.fieldInvalid", {
                field: parsed.error.issues[0]?.path.join(".") || "content",
            }),
        }
    const projectId = getDefaultStore().get(projectIdAtom) ?? ""
    if (!projectId) return {kind: "failed"}
    try {
        const created = await createSkillWorkflow({projectId, skill: parsed.data})
        invalidateSkillsListCache()
        return {
            kind: "published",
            entry: {
                ...buildSkillEmbedEntry({
                    slug: created.slug,
                    workflowId: created.workflowId,
                    name: parsed.data.name,
                    description: parsed.data.description,
                    mode: "latest",
                }),
            },
        }
    } catch (error) {
        const reason = refusalOf(error)
        return reason ? {kind: "refused", reason} : {kind: "failed"}
    }
}
