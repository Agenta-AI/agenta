import {defineView, type ConfigItemRef} from "@agenta/ui/view-stack"

import {SkillViewSkeleton} from "../../SkillSkeletons"
import {isEmbedRefSkill, staticEmbedSlug} from "../itemDescriptors"
import {indexOfEntry} from "../useSkillRemoval"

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
    const own = key !== null && skills.filter((entry) => nameKeyOf(entry) === key).length === 1
    return {list: "skills", key: own ? key : `#${index}`}
}

const placeOf = (key: string): number | null => {
    const place = /^#(\d+)$/.exec(key)
    return place ? Number(place[1]) : null
}

/**
 * Where the skill with this address is as a view opens, or -1. A skill published since then is a
 * registry reference that keeps the skill's name beside it.
 */
export const skillIndexOf = (skills: readonly unknown[], key: string): number => {
    const place = placeOf(key)
    if (place !== null) return place < skills.length ? place : -1
    const exact = skills.findIndex((entry) => nameKeyOf(entry) === key)
    if (exact !== -1) return exact
    return skills.findIndex((entry) => isEmbedRefSkill(entry) && asSkill(entry)?.name === key)
}

/**
 * Where the skill that a view opened is now, or -1. A place never stands for the skill: after a
 * neighbour left, another skill is at it. Changed by someone else, only a name of its own finds it.
 */
export const openedSkillIndex = (
    skills: readonly unknown[],
    key: string,
    opened: unknown,
): number => {
    const place = placeOf(key)
    const same = indexOfEntry(skills, {index: place ?? -1, entry: opened})
    if (same !== -1) return same
    const name = nameKeyOf(opened)
    if (name === null || (place !== null && !isEmbedRefSkill(opened))) return -1
    const named = skills.flatMap((entry, index) => (nameKeyOf(entry) === name ? [index] : []))
    return named.length === 1 ? named[0] : -1
}
