import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import {skillTitle, useRegistrySkill} from "@agenta/skills-ui"

import {EntityMentionCard} from "./EntityMentionCard"

/** A skill chip's hover card, from the project's skill registry. */
export const SkillMentionDetails = ({
    slug,
    mark,
    fallbackName,
    onOpen,
}: {
    slug: string
    mark: ReactNode
    fallbackName: string
    onOpen: () => void
}) => {
    const t = useT(chatMobileTurnCatalog)
    const {item, raw, query} = useRegistrySkill(slug)
    const usedBy = raw?.used_by_count
    return (
        <EntityMentionCard
            kind="skill"
            mark={mark}
            fallbackName={fallbackName}
            onOpen={onOpen}
            details={
                item && raw
                    ? {
                          state: "ready",
                          name: skillTitle(item),
                          description: raw.skill_description || raw.description,
                          meta: usedBy ? t("chat.mobileTurn.entityUsedBy", {count: usedBy}) : undefined,
                          updatedAt: raw.updated_at,
                      }
                    : query.isPending
                      ? {state: "loading"}
                      : {state: "error"}
            }
        />
    )
}
