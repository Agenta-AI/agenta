import {agentIconChrome, type AgentIconSelection} from "@agenta/ui/agent-icon"
import {cn} from "@agenta/ui/styles"
import {Robot} from "@phosphor-icons/react"

/** The agent's own icon and tile color, or a grey robot. 24px in a row, 40px on its view. */
export const SubagentMark = ({
    icon,
    size = 24,
}: {
    icon: AgentIconSelection | null
    size?: 24 | 40
}) => {
    const glyph = size === 40 ? 20 : 14
    const chrome = agentIconChrome(icon, {
        size: glyph,
        fallbackGlyph: <Robot size={glyph} />,
        fallbackClassName: "bg-secondary text-muted-foreground",
    })
    return (
        <span
            className={cn(
                "flex items-center justify-center",
                size === 40 ? "size-10 rounded-lg" : "size-6 rounded-md",
                chrome.className,
            )}
            style={chrome.style}
        >
            {chrome.glyph}
        </span>
    )
}
