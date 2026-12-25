import type {ReactNode, Ref} from "react"

import {
    SKILL_NAME_MAX,
    skillNameProblem,
    slugifySkillName,
    type SkillNameProblem,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {SkillMark} from "@agenta/ui/agent-icon"
import {ItemHero} from "@agenta/ui/composed"

export const NAME_PROBLEM_KEY = {
    missing: "skills.editor.nameMissing",
    format: "skills.editor.nameFormat",
    tooLong: "skills.editor.nameTooLong",
} as const satisfies Record<SkillNameProblem, string>

export interface SkillHeroProps {
    name: string
    /** Absent: the name is plain text. */
    edit?: {
        onChange: (name: string) => void
        disabled?: boolean
        autoFocus?: boolean
        /** False while a new skill waits for its first name. */
        showMissing: boolean
        inputRef?: Ref<HTMLInputElement>
    }
    meta?: ReactNode
    status?: ReactNode
}

/** The head of a skill view: its Mark and its name, edited in place with a one-click fix. */
export function SkillHero({name, edit, meta, status}: SkillHeroProps) {
    const t = useT(skillsEditorCatalog)
    const mark = <SkillMark size={40} />
    if (!edit) return <ItemHero mark={mark} title={name} meta={meta} status={status} />
    const problem = skillNameProblem(name)
    const shown = problem === "missing" && !edit.showMissing ? null : problem
    const slug = shown && shown !== "missing" ? slugifySkillName(name) : ""
    return (
        <ItemHero
            mark={mark}
            title={name}
            meta={meta}
            status={status}
            editable={{
                value: name,
                onChange: edit.onChange,
                disabled: edit.disabled,
                autoFocus: edit.autoFocus,
                inputRef: edit.inputRef,
                "aria-label": t("skills.editor.name"),
                placeholder: t("skills.editor.newNamePlaceholder"),
                error: shown ? t(NAME_PROBLEM_KEY[shown], {max: SKILL_NAME_MAX}) : undefined,
                errorAction: slug
                    ? {
                          label: t("skills.editor.useName", {name: slug}),
                          onSelect: () => edit.onChange(slug),
                      }
                    : undefined,
            }}
        />
    )
}
