import {useCallback, useRef} from "react"

import {stableStringify} from "@agenta/entities/workflow/commitDiff"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {usePaneFeatures, usePaneToast} from "@agenta/ui/pane"

import {describeSkill, isEmbedRefSkill, staticEmbedSlug} from "./itemDescriptors"
import {useAgentConfigWriter} from "./useAgentConfigWriter"

interface SkillAt {
    index: number
    entry: unknown
}

export const skillsOf = (agent: Record<string, unknown>): unknown[] =>
    Array.isArray(agent.skills) ? agent.skills : []

/** What two entries of one agent must not share: the registry slug, or an inline skill's name. */
const identityOf = (entry: unknown): string | null => {
    if (!entry || typeof entry !== "object") return null
    const skill = entry as Record<string, unknown>
    if (isEmbedRefSkill(skill)) {
        const slug = staticEmbedSlug(skill)
        return slug ? `registry:${slug}` : null
    }
    return typeof skill.name === "string" && skill.name ? `agent:${skill.name}` : null
}

/** Where `entry` is now: at `index`, or moved since it was read. -1 when no entry is the same. */
export const indexOfEntry = (skills: readonly unknown[], {index, entry}: SkillAt): number => {
    const key = stableStringify(entry)
    const same = (each: unknown) => stableStringify(each) === key
    return same(skills[index]) ? index : skills.findIndex(same)
}

/** Without `entry`, which is at `index` or moved since the row was drawn. Null when it is gone. */
export const takeSkill = (
    skills: unknown[],
    {index, entry}: SkillAt,
): {skills: unknown[]; removed: SkillAt} | null => {
    const at = indexOfEntry(skills, {index, entry})
    if (at === -1) return null
    return {skills: skills.filter((_, i) => i !== at), removed: {index: at, entry: skills[at]}}
}

/** The whole entry back at its place; nothing when the same skill is on the agent again. */
export const restoreSkill = (skills: unknown[], {index, entry}: SkillAt): unknown[] => {
    const identity = identityOf(entry)
    if (identity && skills.some((each) => identityOf(each) === identity)) return skills
    return [...skills.slice(0, index), entry, ...skills.slice(index)]
}

/** Removes a skill from the agent at once, with Undo in the pane's toast. */
export const useSkillRemoval = (revisionId: string) => {
    const t = useT(skillsEditorCatalog)
    const toast = usePaneToast()
    const {undoRemove} = usePaneFeatures()
    const {update} = useAgentConfigWriter(revisionId)
    // Auto-save can move the revision before the person presses Undo.
    const updateRef = useRef(update)
    updateRef.current = update
    return useCallback(
        (index: number, entry: unknown) => {
            const done: {removed?: SkillAt} = {}
            updateRef.current((agent) => {
                const taken = takeSkill(skillsOf(agent), {index, entry})
                if (!taken) return agent
                done.removed = taken.removed
                return {...agent, skills: taken.skills}
            })
            const undo = done.removed
            if (!undo || !undoRemove) return
            toast.show({
                kind: "success",
                text: t("skills.editor.removed", {name: describeSkill(entry).name}),
                action: {
                    label: t("skills.editor.undo"),
                    onSelect: () =>
                        updateRef.current((agent) => ({
                            ...agent,
                            skills: restoreSkill(skillsOf(agent), undo),
                        })),
                },
            })
        },
        [t, toast, undoRemove],
    )
}
