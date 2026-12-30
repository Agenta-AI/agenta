import {AutomationIcon, SkillIcon} from "@agenta/ui/icons"
import {Chats, Robot, type Icon} from "@phosphor-icons/react"

import type {EntityKind} from "./entityLink"

/** The product icon of each kind (`rules.json`, product icons). */
export const ENTITY_ICONS: Record<EntityKind, Icon> = {
    agent: Robot,
    skill: SkillIcon,
    automation: AutomationIcon,
    session: Chats,
}

export const ENTITY_OPEN_KEYS = {
    agent: "chat.mobileTurn.entityOpenAgent",
    skill: "chat.mobileTurn.entityOpenSkill",
    automation: "chat.mobileTurn.entityOpenAutomation",
    session: "chat.mobileTurn.entityOpenSession",
} as const satisfies Record<EntityKind, string>

/** What a hover card shows of an entity, once read. */
export type EntityMentionDetails =
    | {state: "loading"}
    | {state: "error"; retrying: boolean; onRetry: () => void}
    | {
          state: "ready"
          name: string
          description?: string | null
      }
