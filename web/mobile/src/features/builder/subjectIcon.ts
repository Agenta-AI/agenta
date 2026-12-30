import {AutomationIcon, SkillIcon} from "@agenta/ui/icons"
import {Chats, Plugs, Robot, type Icon} from "@phosphor-icons/react"

import type {BuilderItemKind, BuilderSubject} from "./pageContext"

/** The product term icon of a subject or a picked item (ICON-05). */
export const subjectIcon = (kind: BuilderSubject["kind"] | BuilderItemKind): Icon => {
    switch (kind) {
        case "skill":
        case "skills":
            return SkillIcon
        case "automation":
        case "automations":
            return AutomationIcon
        case "session":
        case "sessions":
            return Chats
        case "connections":
            return Plugs
        default:
            return Robot
    }
}
