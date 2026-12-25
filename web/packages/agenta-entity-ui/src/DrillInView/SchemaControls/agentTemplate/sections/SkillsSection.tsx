import {formatList, useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {SkillMark} from "@agenta/ui/agent-icon"
import {
    EmptyRow,
    ListRow,
    type ListRowAction,
    type ListRowEnd,
    type RowBadge,
} from "@agenta/ui/composed"
import {CompassIcon, TrashIcon} from "@phosphor-icons/react"

import {describeSkill, isStaticSkill, skillCommandName} from "../itemDescriptors"
import {statusBadge, type ItemRowStatus} from "../statusBadge"
import {useSkillRemoval} from "../useSkillRemoval"

import type {AgentTemplateT, SectionResult} from "./types"

const DOCS_HREF = "https://docs.agenta.ai/guides/manage-skills"

export interface SkillsSectionParams {
    t: AgentTemplateT
    hasSkills: boolean
    fieldTitle: (field: string, fallback: string) => string
    disabled?: boolean
    /** A skill that shows read-only and has no remove (see `isReadOnlySkill`). */
    readOnlySkill: (skill: unknown) => boolean
    skills: unknown[]
    revisionId: string
    /** Opens "Add skills", the list that adds, removes and creates skills. */
    handleAddSkill: () => void
    openSkillItem: (index: number, skill: unknown) => void
    skillStatusFor?: (skill: unknown, index: number) => ItemRowStatus | undefined
}

/** The agent's skills: inline SKILL.md packages and `@ag.embed` references. */
export const skillsSection = ({
    t,
    hasSkills,
    fieldTitle,
    handleAddSkill,
    ...rows
}: SkillsSectionParams): SectionResult =>
    hasSkills && {
        key: "skills",
        icon: <CompassIcon />,
        title: fieldTitle("skills", t("entityUi.agentTemplate.skills")),
        phoneSummary: formatList(
            rows.skills.map((skill) => skillCommandName(skill) ?? describeSkill(skill).name),
        ),
        add: rows.disabled
            ? undefined
            : {
                  kind: "action",
                  label: t("entityUi.agentTemplate.addSkill"),
                  onSelect: handleAddSkill,
              },
        // Read only and empty: the label alone.
        content: rows.disabled && rows.skills.length === 0 ? null : <SkillRows {...rows} />,
    }

function SkillRows({
    skills,
    disabled,
    readOnlySkill,
    revisionId,
    openSkillItem,
    skillStatusFor,
}: Pick<
    SkillsSectionParams,
    "skills" | "disabled" | "readOnlySkill" | "revisionId" | "openSkillItem" | "skillStatusFor"
>) {
    const t = useT(skillsAgentCatalog, skillsEditorCatalog)
    const remove = useSkillRemoval(revisionId)
    if (skills.length === 0)
        return (
            <EmptyRow icon={<CompassIcon />} docsHref={DOCS_HREF}>
                {t("skills.agent.emptySection")}
            </EmptyRow>
        )
    const builtIn: RowBadge = {kind: "status", tone: "default", label: t("skills.agent.byAgenta")}
    return skills.map((skill, index) => {
        const {name, description} = describeSkill(skill)
        const badge = isStaticSkill(skill) ? builtIn : statusBadge(skillStatusFor?.(skill, index))
        const trash: ListRowAction | undefined =
            disabled || readOnlySkill(skill)
                ? undefined
                : {
                      key: "remove",
                      label: t("skills.editor.removeNamed", {name}),
                      icon: <TrashIcon aria-hidden />,
                      onSelect: () => remove(index, skill),
                  }
        const end: ListRowEnd | undefined = badge && {kind: "badge", badge, hoverAction: trash}
        return (
            <ListRow
                // Two entries can share a name, so the place is part of the key.
                key={`${index}:${name}`}
                mark={<SkillMark size={24} />}
                title={name}
                meta={description}
                end={end}
                actions={trash && !badge ? [trash] : undefined}
                onOpen={disabled ? undefined : () => openSkillItem(index, skill)}
            />
        )
    })
}
