import {formatList, useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {SkillMark} from "@agenta/ui/agent-icon"
import {EmptyRow, ListRow, type ListRowAction, type RowBadge} from "@agenta/ui/composed"
import {CompassIcon, TrashIcon} from "@phosphor-icons/react"

import {describeSkill, skillCommandName} from "../itemDescriptors"
import {statusBadge, type ItemRowStatus} from "../statusBadge"

import type {AgentTemplateT, SectionResult} from "./types"

const DOCS_HREF = "https://docs.agenta.ai/guides/manage-skills"

interface SkillRowsParams {
    disabled?: boolean
    /** A skill that shows read-only and has no remove (see `isReadOnlySkill`). */
    readOnlySkill: (skill: unknown) => boolean
    skills: unknown[]
    /** Removes at once, with Undo. */
    removeSkill: (index: number, skill: unknown) => void
    openSkillItem: (index: number, skill: unknown) => void
    skillStatusFor?: (skill: unknown, index: number) => ItemRowStatus | undefined
}

export interface SkillsSectionParams extends SkillRowsParams {
    t: AgentTemplateT
    hasSkills: boolean
    fieldTitle: (field: string, fallback: string) => string
    /** Opens "Add skills", the list that adds, removes and creates skills. */
    handleAddSkill: () => void
}

/** The agent's skills: inline SKILL.md packages and `@ag.embed` references. */
export const skillsSection = ({
    t,
    hasSkills,
    fieldTitle,
    handleAddSkill,
    skills,
    ...row
}: SkillsSectionParams): SectionResult => {
    if (!hasSkills) return false
    const keys = skillKeys(skills)
    return {
        key: "skills",
        icon: <CompassIcon />,
        title: fieldTitle("skills", t("entityUi.agentTemplate.skills")),
        phoneSummary: formatList(
            skills.map((skill) => skillCommandName(skill) ?? describeSkill(skill).name),
        ),
        add: row.disabled
            ? undefined
            : {
                  kind: "action",
                  label: t("entityUi.agentTemplate.addSkill"),
                  onSelect: handleAddSkill,
              },
        foldKey: "skills",
        content: skills.length
            ? skills.map((skill, index) => (
                  <SkillRow key={keys[index]} skill={skill} index={index} {...row} />
              ))
            : row.disabled
              ? // Read only and empty: the label alone.
                null
              : [<NoSkills key="empty" />],
    }
}

/** One key per entry: its name, and a number when two entries share it. */
const skillKeys = (skills: unknown[]): string[] => {
    const seen = new Map<string, number>()
    return skills.map((skill) => {
        const {name} = describeSkill(skill)
        const count = seen.get(name) ?? 0
        seen.set(name, count + 1)
        return `${name}#${count}`
    })
}

function NoSkills() {
    const t = useT(skillsAgentCatalog)
    return (
        <EmptyRow icon={<CompassIcon />} docsHref={DOCS_HREF}>
            {t("skills.agent.emptySection")}
        </EmptyRow>
    )
}

function SkillRow({
    skill,
    index,
    disabled,
    readOnlySkill,
    removeSkill,
    openSkillItem,
    skillStatusFor,
}: Omit<SkillRowsParams, "skills"> & {skill: unknown; index: number}) {
    const t = useT(skillsAgentCatalog, skillsEditorCatalog)
    const {name, description} = describeSkill(skill)
    // Agenta's own skills and the ones the agent's code owns: they open read only.
    const readOnly = readOnlySkill(skill)
    const badge: RowBadge | undefined = readOnly
        ? {kind: "status", tone: "default", label: t("skills.agent.byAgenta")}
        : statusBadge(skillStatusFor?.(skill, index))
    const trash: ListRowAction | undefined =
        disabled || readOnly
            ? undefined
            : {
                  key: "remove",
                  label: t("skills.editor.removeNamed", {name}),
                  icon: <TrashIcon aria-hidden />,
                  onSelect: () => removeSkill(index, skill),
              }
    return (
        <ListRow
            mark={<SkillMark size={24} />}
            title={name}
            meta={description}
            end={badge && {kind: "badge", badge}}
            actions={trash && [trash]}
            onOpen={disabled ? undefined : () => openSkillItem(index, skill)}
        />
    )
}
