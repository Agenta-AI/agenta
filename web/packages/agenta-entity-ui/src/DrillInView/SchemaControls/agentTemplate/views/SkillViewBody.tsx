import {useDrillInUI} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import skillViewCatalog from "@agenta/i18n/catalogs/entityUi.skillView"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {CompassIcon} from "@phosphor-icons/react"

import {isReadOnlySkill, useAgentConfigScope} from "../agentConfigScope"
import {describeSkill, isEmbedRefSkill, staticEmbedSlug} from "../itemDescriptors"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {skillsOf} from "../useSkillRemoval"

import {RemovedItemState} from "./RemovedItemState"
import {skillIndexOf, type SkillViewParams} from "./skillView"

/**
 * One skill of the agent, found by key in the list as it is now: a builder save that removes it
 * never puts another skill here. The skills bridge has both bodies.
 */
const SkillViewBody = ({params, target, nav, readOnly}: ViewProps<SkillViewParams>) => {
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const scope = useAgentConfigScope()
    const {skills: bridge} = useDrillInUI()
    const {key} = params.item
    const skills = skillsOf(writer.agent)
    const found = skills[skillIndexOf(skills, key)]
    const entry = found && typeof found === "object" ? (found as Record<string, unknown>) : null

    if (!bridge) return null
    if (!entry)
        return (
            <RemovedSkill
                title={key.startsWith("#") ? describeSkill(undefined).name : key}
                onBack={nav.cancel}
            />
        )
    const noEdit = Boolean(readOnly) || writer.readOnly
    if (isEmbedRefSkill(entry))
        return (
            <bridge.RegistrySkillBody
                // A reference with no slug names no skill: the body says that it did not load.
                params={{slug: staticEmbedSlug(entry) ?? ""}}
                target={target}
                nav={nav}
                readOnly={noEdit || undefined}
            />
        )
    return (
        <bridge.AgentOnlySkillBody
            entry={entry}
            title={describeSkill(entry).name}
            access={noEdit ? "read_only" : isReadOnlySkill(entry, scope) ? "locked" : "edit"}
            onReplace={(next) => {
                let replaced = false
                writer.update((agent) => {
                    const now = skillsOf(agent)
                    const index = skillIndexOf(now, key)
                    if (index === -1 || isEmbedRefSkill(now[index])) return agent
                    replaced = true
                    return {...agent, skills: now.map((each, i) => (i === index ? next : each))}
                })
                return replaced
            }}
            keepsAddress={(name) => key === name || key.startsWith("#")}
            nav={nav}
        />
    )
}

const RemovedSkill = ({title, onBack}: {title: string; onBack: () => void}) => {
    const t = useT(skillViewCatalog)
    useViewTitle(title)
    useViewForm({dirty: false, blocked: null, actionRow: false, save: async () => false})
    return (
        <RemovedItemState
            icon={<CompassIcon />}
            message={t("entityUi.skillView.removedState")}
            onBack={onBack}
        />
    )
}

export default SkillViewBody
