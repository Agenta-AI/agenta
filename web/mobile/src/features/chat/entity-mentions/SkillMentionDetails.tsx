import type {ReactNode} from "react"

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
    const {item, raw, query} = useRegistrySkill(slug)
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
                      }
                    : query.isPending
                      ? {state: "loading"}
                      : {
                            state: "error",
                            retrying: query.isFetching,
                            onRetry: () => void query.refetch(),
                        }
            }
        />
    )
}
