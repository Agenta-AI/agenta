import type {ReactNode} from "react"

import type {SessionHeading} from "@agenta/navigation/sidebar"
import {AutomationIcon, PushPinIcon} from "@agenta/ui/icons"
import {RobotIcon, SparkleIcon} from "@phosphor-icons/react"

import {isBuilderAgent} from "../builder/isBuilderAgent"

import {AgentPlainIcon} from "./AgentTile"

/** The icon of a heading in a list grouped by agent, the same one its page or its agent has. */
export const sessionHeadingIcon = (heading: SessionHeading): ReactNode => {
    switch (heading.kind) {
        case "agent":
            return isBuilderAgent(heading.agentId) ? (
                <SparkleIcon size={16} />
            ) : (
                <AgentPlainIcon agentId={heading.agentId} />
            )
        case "pinned":
            return <PushPinIcon size={16} />
        case "automations":
            return <AutomationIcon size={16} />
        case "no-agent":
            return <RobotIcon size={16} />
        case "recent":
        case "today":
        case "yesterday":
        case "day":
        case "undated":
        case "status":
            return null
        default: {
            const unknown: never = heading
            return unknown
        }
    }
}
