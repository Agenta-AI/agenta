import {useCallback, useMemo} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import skillsAgentCatalog from "@agenta/i18n/catalogs/skills.agent"
import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useSetAtom} from "jotai"

import {isEmbedRefSkill, staticEmbedSlug} from "../itemDescriptors"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {skillsOf} from "../useSkillRemoval"

import {skillAddNewView, type SkillAddViewParams} from "./skillAddView"

type Skill = Record<string, unknown>

const embedSlugOf = (entry: unknown): string | undefined =>
    entry && typeof entry === "object" && isEmbedRefSkill(entry)
        ? staticEmbedSlug({...entry})
        : undefined

/** The registry list of the skills bridge; each add and remove writes the agent at once. */
const SkillAddViewBody = ({target, nav}: ViewProps<SkillAddViewParams>) => {
    const t = useT(skillsAgentCatalog)
    useViewTitle(t("skills.agent.addTitle"))
    const {skills: bridge} = useDrillInUI()
    const {agent, update} = useAgentConfigWriter(
        target.kind === "agent_draft" ? target.revisionId : "",
    )

    const addedSlugs = useMemo(
        () => skillsOf(agent).flatMap((entry) => embedSlugOf(entry) ?? []),
        [agent],
    )

    // Each write reads the agent at write time, so two quick clicks both land.
    const onAdd = useCallback(
        (entry: Skill) => {
            const slug = embedSlugOf(entry)
            if (!slug) return
            update((current) =>
                skillsOf(current).some((s) => embedSlugOf(s) === slug)
                    ? current
                    : {...current, skills: [...skillsOf(current), entry]},
            )
        },
        [update],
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
    const onNewSkill = useCallback(
        () => void push?.(skillAddNewView, {}, target, (entries) => entries.forEach(onAdd)),
        [onAdd, push, target],
    )
    if (!bridge) return null
    return (
        <bridge.AddSkillsBody
            addedSlugs={addedSlugs}
            onAdd={onAdd}
            onRemove={onRemove}
            onNewSkill={onNewSkill}
        />
    )
}

/** "New skill": the create steps of the skills bridge. */
export const SkillNewViewBody = ({nav}: ViewProps<SkillAddViewParams, Skill[]>) => {
    const t = useT(skillsAgentCatalog)
    const {skills: bridge} = useDrillInUI()
    const prefill = useSetAtom(composerPrefillRequestAtom)
    if (!bridge) return null
    return (
        <bridge.NewSkillBody
            onFinish={nav.finish}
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
