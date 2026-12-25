import {
    hasBadFilePath,
    SKILL_BODY_MAX,
    SKILL_DESCRIPTION_MAX,
    SKILL_NAME_MAX,
    skillNameProblem,
    textLength,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"

import type {SkillDraft} from "./skillDraft"
import {NAME_PROBLEM_KEY} from "./SkillHero"

/**
 * Why a run and the registry would refuse this skill, or null. A new skill leaves out the empty
 * Description and Instructions: its first press of Save marks those fields.
 */
export function useSkillProblem(draft: SkillDraft, {isNew = false} = {}): string | null {
    const t = useT(skillsEditorCatalog)
    const name = skillNameProblem(draft.name)
    if (name) return t(NAME_PROBLEM_KEY[name], {max: SKILL_NAME_MAX})
    if (!isNew && !draft.description.trim()) return t("skills.editor.descriptionMissing")
    if (textLength(draft.description) > SKILL_DESCRIPTION_MAX)
        return t("skills.editor.descriptionTooLong")
    if (!isNew && !draft.body.trim()) return t("skills.editor.instructionsMissing")
    if (textLength(draft.body) > SKILL_BODY_MAX) return t("skills.editor.instructionsTooLong")
    return hasBadFilePath(draft.files) ? t("skills.editor.badPath") : null
}
