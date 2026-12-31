import {Chats, Compass, Lightning, Plugs, Robot, type Icon} from "@phosphor-icons/react"

import type {BuilderItemKind, BuilderSubject} from "./pageContext"

/** The product term icon of a subject or a picked item (ICON-05). */
export const subjectIcon = (kind: BuilderSubject["kind"] | BuilderItemKind): Icon => {
    switch (kind) {
        case "skill":
        case "skills":
            return Compass
        case "automation":
        case "automations":
            return Lightning
        case "session":
        case "sessions":
            return Chats
        case "connections":
            return Plugs
        default:
            return Robot
    }
}
