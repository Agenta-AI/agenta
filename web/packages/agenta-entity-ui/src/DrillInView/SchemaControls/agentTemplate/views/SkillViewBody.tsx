import {useState} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import skillViewCatalog from "@agenta/i18n/catalogs/entityUi.skillView"
import {useIsPanePhone} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {CompassIcon} from "@phosphor-icons/react"

import {isReadOnlySkill, useAgentConfigScope} from "../agentConfigScope"
import {describeSkill, isEmbedRefSkill, staticEmbedSlug} from "../itemDescriptors"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {skillsOf, useSkillRemoval} from "../useSkillRemoval"

import {RemovedItemState} from "./RemovedItemState"
import {openedSkillIndex, skillIndexOf, type SkillViewParams} from "./skillView"

/**
 * One skill of the agent, followed in the list as it is now: a builder save that removes it never
 * puts another skill here, and Save never writes over another one. The skills bridge has both bodies.
 */
const SkillViewBody = ({params, target, nav, readOnly}: ViewProps<SkillViewParams>) => {
    const revisionId = target.kind === "agent_draft" ? target.revisionId : ""
    const writer = useAgentConfigWriter(revisionId)
    const removeSkill = useSkillRemoval(revisionId)
    const phone = useIsPanePhone()
    const scope = useAgentConfigScope()
    const {skills: bridge} = useDrillInUI()
    const {key} = params.item
    const skills = skillsOf(writer.agent)
    const [opened, setOpened] = useState<unknown>()
    const found =
        skills[
            opened === undefined ? skillIndexOf(skills, key) : openedSkillIndex(skills, key, opened)
        ]
    if (opened === undefined && found !== undefined) setOpened(found)
    const entry = found && typeof found === "object" ? (found as Record<string, unknown>) : null

    if (!bridge) return null
    const slug = entry && isEmbedRefSkill(entry) ? staticEmbedSlug(entry) : null
    // A reference with no slug names no skill.
    if (!entry || slug === undefined)
        return (
            <RemovedSkill
                title={key.startsWith("#") ? describeSkill(undefined).name : key}
                onBack={nav.cancel}
            />
        )
    const locked = isReadOnlySkill(entry, scope)
    // The rows of a phone have no trash.
    const onRemove =
        phone && !writer.readOnly && !locked
            ? () => {
                  removeSkill(skills.indexOf(found), found)
                  nav.cancel()
              }
            : undefined
    const noEdit = Boolean(readOnly) || writer.readOnly
    if (slug !== null)
        return (
            <bridge.RegistrySkillBody
                params={{slug}}
                target={target}
                nav={nav}
                readOnly={noEdit || undefined}
                onRemove={onRemove}
            />
        )
    /** The opened entry becomes `next`; `done` is false when another writer took it away. */
    const replaceWith = (next: Record<string, unknown>) => {
        let replaced = false
        return {
            write: (agent: Record<string, unknown>) => {
                const now = skillsOf(agent)
                const index = openedSkillIndex(now, key, opened)
                if (index === -1 || isEmbedRefSkill(now[index])) return agent
                replaced = true
                setOpened(next)
                return {...agent, skills: now.map((each, i) => (i === index ? next : each))}
            },
            done: () => replaced,
        }
    }
    return (
        <bridge.AgentOnlySkillBody
            entry={entry}
            title={describeSkill(entry).name}
            access={noEdit ? "read_only" : locked ? "locked" : "edit"}
            onRemove={onRemove}
            onReplace={(next) => {
                const swap = replaceWith(next)
                writer.update(swap.write)
                return swap.done()
            }}
            onSave={async (next) => {
                const swap = replaceWith(next)
                if (await writer.save(swap.write)) return swap.done()
                setOpened(opened)
                return false
            }}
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
