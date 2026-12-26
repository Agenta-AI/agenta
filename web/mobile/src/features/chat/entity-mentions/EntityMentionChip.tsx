import {Children, isValidElement, useState, type MouseEvent, type ReactNode} from "react"

import {AgentGlyph} from "@agenta/entity-ui/agent"
import {INLINE_REF, InlineRefLabel} from "@agenta/ui/composed"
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

/** An entity the agent linked, named in the sentence; hover shows its details, a click opens it. */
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
                    className={`${INLINE_REF} max-w-popover-sm`}
                >
                    <InlineRefLabel
                        icon={
                            agentId ? (
                                <AgentGlyph
                                    workflowId={agentId}
                                    size={14}
                                    fallback={<Icon size={14} aria-hidden />}
                                />
                            ) : (
                                <Icon size={14} aria-hidden />
                            )
                        }
                    >
                        {children}
                    </InlineRefLabel>
                </a>
            </HoverCardTrigger>
            <HoverCardContent
                align="start"
                sideOffset={4}
                collisionPadding={12}
                // The chat's own column, which in the Builder pane is narrower than the window.
                collisionBoundary={chip?.closest(".overflow-y-auto")}
                className="w-72 max-w-(--radix-hover-card-content-available-width) overflow-hidden p-0 font-normal no-underline"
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
