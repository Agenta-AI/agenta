import {useCallback, useMemo} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useSetAtom} from "jotai"

import {isEmbedRefSkill, staticEmbedSlug} from "../itemDescriptors"
import {useAgentConfigWriter, type AgentConfigWriter} from "../useAgentConfigWriter"
import {skillsOf} from "../useSkillRemoval"

import {skillAddNewView, type SkillAddViewParams} from "./skillAddView"

type Skill = Record<string, unknown>

const embedSlugOf = (entry: unknown): string | undefined =>
    entry && typeof entry === "object" && isEmbedRefSkill(entry)
        ? staticEmbedSlug({...entry})
        : undefined

/** Adds registry references to the agent. Each write reads it at write time, so two clicks land. */
const useAddSkills = (update: AgentConfigWriter["update"]) =>
    useCallback(
        (entries: Skill[]) =>
            update((current) => {
                const skills = [...skillsOf(current)]
                for (const entry of entries) {
                    const slug = embedSlugOf(entry)
                    if (slug && !skills.some((each) => embedSlugOf(each) === slug))
                        skills.push(entry)
                }
                return {...current, skills}
            }),
        [update],
    )

const revisionOf = (target: ViewProps<SkillAddViewParams>["target"]) =>
    target.kind === "agent_draft" ? target.revisionId : ""

/** The registry list of the skills bridge; each add and remove writes the agent at once. */
const SkillAddViewBody = ({target, nav}: ViewProps<SkillAddViewParams>) => {
    const t = useT(skillsAgentCatalog)
    useViewTitle(t("skills.agent.addTitle"))
    const {skills: bridge} = useDrillInUI()
    const {agent, update} = useAgentConfigWriter(revisionOf(target))
    const add = useAddSkills(update)

    const addedSlugs = useMemo(
        () => skillsOf(agent).flatMap((entry) => embedSlugOf(entry) ?? []),
        [agent],
    )

    const onRemove = useCallback(
        (slug: string) =>
            update((current) => ({
                ...current,
                skills: skillsOf(current).filter((s) => embedSlugOf(s) !== slug),
            })),
        [update],
    )

    const {push} = nav
    const onNewSkill = useCallback(() => void push?.(skillAddNewView, {}, target), [push, target])
    if (!bridge) return null
    return (
        <bridge.AddSkillsBody
            addedSlugs={addedSlugs}
            onAdd={(entry) => add([entry])}
            onRemove={onRemove}
            onNewSkill={onNewSkill}
        />
    )
}

/** "New skill": the create steps of the skills bridge. */
export const SkillNewViewBody = ({target, nav}: ViewProps<SkillAddViewParams>) => {
    const t = useT(skillsAgentCatalog)
    const {skills: bridge} = useDrillInUI()
    const add = useAddSkills(useAgentConfigWriter(revisionOf(target)).update)
    const prefill = useSetAtom(composerPrefillRequestAtom)
    if (!bridge) return null
    return (
        <bridge.NewSkillBody
            onAdd={add}
            onFinish={() => nav.finish()}
            onCancel={nav.cancel}
            onCreateWithAi={() => {
                nav.cancel()
                // The host opens the Builder; its composer takes the text.
                prefill({id: Date.now(), text: t("skills.agent.aiPrompt")})
            }}
        />
    )
}

export default SkillAddViewBody
