import {Children, isValidElement, useState, type MouseEvent, type ReactNode} from "react"

import {MENTION_CHIP} from "@agenta/chat/transcript"
import {AgentGlyph, useAgentIconChrome} from "@agenta/entity-ui/agent"
import {HoverCard, HoverCardContent, HoverCardTrigger} from "@agenta/ui/ui"
import dynamic from "next/dynamic"

import type {EntityLink} from "./entityLink"
import {ENTITY_ICONS} from "./entityMentionKinds"

// The readers pull the skill and automation packages: loaded on the first hover, not with the chat.
const EntityMentionDetailsFor = dynamic(
    () => import("./EntityMentionDetailsFor").then((module) => module.EntityMentionDetailsFor),
    {ssr: false},
)

/** The plain words of a link's children. */
const textOf = (node: ReactNode): string =>
    Children.toArray(node)
        .map((child) =>
            typeof child === "string" || typeof child === "number"
                ? String(child)
                : isValidElement<{children?: ReactNode}>(child)
                  ? textOf(child.props.children)
                  : "",
        )
        .join("")

/** A click with a modifier key or another button stays the browser's (new tab, copy link). */
const isPlainClick = (event: MouseEvent) =>
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** An entity the agent linked, as an inline chip; hover shows its details, a click opens it. */
export const EntityMentionChip = ({
    entity,
    href,
    projectId,
    onOpen,
    children,
}: {
    entity: EntityLink
    href: string
    projectId: string
    onOpen: () => void
    children: ReactNode
}) => {
    const Icon = ENTITY_ICONS[entity.kind]
    const name = textOf(children)
    const [chip, setChip] = useState<HTMLAnchorElement | null>(null)
    const agentId = entity.kind === "agent" ? entity.ref : null
    // An agent chip wears the agent's own icon and tint, as its result pill does.
    const chrome = useAgentIconChrome(agentId, {size: 14, fallbackGlyph: null})
    return (
        <HoverCard openDelay={300} closeDelay={100}>
            <HoverCardTrigger asChild>
                <a
                    ref={setChip}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-entity-chip=""
                    onClick={(event) => {
                        if (!isPlainClick(event)) return
                        event.preventDefault()
                        onOpen()
                    }}
                    className={`${MENTION_CHIP} max-w-popover-sm no-underline ${
                        chrome.customised
                            ? "bg-[var(--agent-icon-bg)]/60 dark:bg-[var(--agent-icon-bg-dark)]"
                            : "bg-secondary"
                    }`}
                    style={chrome.customised ? chrome.style : undefined}
                >
                    <span className="flex shrink-0 text-muted-foreground">
                        {agentId ? (
                            <AgentGlyph
                                workflowId={agentId}
                                size={14}
                                fallback={<Icon size={14} aria-hidden />}
                            />
                        ) : (
                            <Icon size={14} aria-hidden />
                        )}
                    </span>
                    <span className="min-w-0 truncate text-foreground">{children}</span>
                </a>
            </HoverCardTrigger>
            <HoverCardContent
                align="start"
                collisionPadding={12}
                // The chat's own column, which in the Builder pane is narrower than the window.
                collisionBoundary={chip?.closest(".overflow-y-auto")}
                className="w-popover-md max-w-(--radix-hover-card-content-available-width) overflow-hidden p-0"
            >
                <EntityMentionDetailsFor
                    entity={entity}
                    projectId={projectId}
                    fallbackName={name}
                    onOpen={onOpen}
                />
            </HoverCardContent>
        </HoverCard>
    )
}
