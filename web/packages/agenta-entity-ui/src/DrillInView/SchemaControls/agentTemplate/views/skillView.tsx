import {defineView, type ConfigItemRef} from "@agenta/ui/view-stack"

import {SkillViewSkeleton} from "../../SkillSkeletons"
import {isEmbedRefSkill, staticEmbedSlug} from "../itemDescriptors"

import {lazyView} from "./lazyView"

export interface SkillViewParams {
    /** The skill, by its key in the agent's skills (`skillItemRef`). */
    item: ConfigItemRef
}

/**
 * One skill of the agent. An agent-only skill saves into the agent configuration, and auto-save
 * saves the version. A registry skill saves a new revision in the skill registry.
 */
export const skillView = defineView<SkillViewParams>({
    id: "agent.skill",
    apply: "on_save",
    section: "skills",
    readOnlyOnPhone: true,
    Component: lazyView(() => import("./SkillViewBody"), <SkillViewSkeleton />),
})

type Skill = Record<string, unknown>

const asSkill = (entry: unknown): Skill | null =>
    entry && typeof entry === "object" ? (entry as Skill) : null

/** The name of an agent-only skill, the embed slug of a registry skill; null when it has none. */
const nameKeyOf = (entry: unknown): string | null => {
    const skill = asSkill(entry)
    if (!skill) return null
    const key = isEmbedRefSkill(skill) ? staticEmbedSlug(skill) : skill.name
    return typeof key === "string" && key ? key : null
}

/** The address of the skill at `index`: its key, or its place when it has none or shares it. */
export const skillItemRef = (skills: readonly unknown[], index: number): ConfigItemRef => {
    const key = nameKeyOf(skills[index])
    const first = key !== null && skills.findIndex((entry) => nameKeyOf(entry) === key) === index
    return {list: "skills", key: first ? key : `#${index}`}
}

/**
 * Where the skill with this key is now, or -1. After "Publish to skill registry" the agent-only
 * skill is a registry reference that keeps the skill's name beside it, so the open view still
 * finds the same skill.
 */
export const skillIndexOf = (skills: readonly unknown[], key: string): number => {
    const place = /^#(\d+)$/.exec(key)
    if (place) return Number(place[1]) < skills.length ? Number(place[1]) : -1
    const exact = skills.findIndex((entry) => nameKeyOf(entry) === key)
    if (exact !== -1) return exact
    return skills.findIndex((entry) => isEmbedRefSkill(entry) && asSkill(entry)?.name === key)
}
