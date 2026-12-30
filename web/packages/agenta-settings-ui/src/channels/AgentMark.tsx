import {useAgentIconChrome} from "@agenta/entity-ui/agent"
import {cn} from "@agenta/ui/ui"
import {RobotIcon} from "@phosphor-icons/react"

const GLYPH = 14

/** An agent's own icon on its 24px tile; the robot glyph when the agent has none. */
export const AgentMark = ({agentId}: {agentId: string}) => {
    const chrome = useAgentIconChrome(agentId, {
        size: GLYPH,
        fallbackGlyph: <RobotIcon size={GLYPH} />,
    })
    return (
        <span
            className={cn(
                "flex size-6 flex-none items-center justify-center rounded-sm",
                chrome.customised ? chrome.className : "bg-muted text-foreground",
            )}
            style={chrome.style}
        >
            {chrome.glyph}
        </span>
    )
}
