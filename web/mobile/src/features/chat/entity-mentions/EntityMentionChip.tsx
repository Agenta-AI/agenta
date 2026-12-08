import {Children, isValidElement, type MouseEvent, type ReactNode} from "react"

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
    return (
        <HoverCard openDelay={300} closeDelay={100}>
            <HoverCardTrigger asChild>
                <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-entity-chip=""
                    onClick={(event) => {
                        if (!isPlainClick(event)) return
                        event.preventDefault()
                        onOpen()
                    }}
                    className="focus-ring inline-flex h-5 max-w-[240px] cursor-pointer items-center gap-1 rounded-sm border-0 bg-secondary px-1.5 align-[-3px] text-label font-medium text-foreground no-underline transition-colors hover:bg-accent"
                >
                    <Icon size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                    <span className="truncate">{children}</span>
                </a>
            </HoverCardTrigger>
            <HoverCardContent align="start" className="w-[300px]">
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
