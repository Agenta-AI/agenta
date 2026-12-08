import {Chats, Compass, Lightning, Robot, type Icon} from "@phosphor-icons/react"

import type {EntityKind} from "./entityLink"

/** The product icon of each kind (`rules.json`, product icons). */
export const ENTITY_ICONS: Record<EntityKind, Icon> = {
    agent: Robot,
    skill: Compass,
    automation: Lightning,
    session: Chats,
}

export const ENTITY_KIND_KEYS = {
    agent: "chat.mobileTurn.entityAgent",
    skill: "chat.mobileTurn.entitySkill",
    automation: "chat.mobileTurn.entityAutomation",
    session: "chat.mobileTurn.entitySession",
} as const satisfies Record<EntityKind, string>

export const ENTITY_OPEN_KEYS = {
    agent: "chat.mobileTurn.entityOpenAgent",
    skill: "chat.mobileTurn.entityOpenSkill",
    automation: "chat.mobileTurn.entityOpenAutomation",
    session: "chat.mobileTurn.entityOpenSession",
} as const satisfies Record<EntityKind, string>

/** What a hover card shows of an entity, once read. */
export type EntityMentionDetails =
    | {state: "loading"}
    | {state: "error"}
    | {state: "ready"; name: string; description?: string | null; facts: string[]}

/** "Updated <date>" for an ISO time, or nothing when there is none. */
export const updatedFact = (
    iso: string | null | undefined,
    t: (key: "chat.mobileTurn.entityUpdated", vars: {date: string}) => string,
    format: (date: Date) => string,
): string[] => {
    const time = iso ? Date.parse(iso) : NaN
    return Number.isFinite(time) ? [t("chat.mobileTurn.entityUpdated", {date: format(new Date(time))})] : []
}
