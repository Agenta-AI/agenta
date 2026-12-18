import type {ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"

import {IconTile} from "./icon-tile"

export interface CardRowProps {
    /** A 16px icon, drawn in a 32px tile. */
    icon?: ReactNode
    /** A mark that brings its own 32px tile (an agent's avatar); it replaces `icon`. */
    mark?: ReactNode
    title: ReactNode
    /** The muted second line. */
    detail?: ReactNode
    /** Facts, then at most one action, at the right. */
    end?: ReactNode
    /** Opens what the card names; the buttons in `end` stay their own. */
    onOpen?: () => void
    openLabel?: string
    /** Set when the card opens something under itself. */
    expanded?: boolean
    /** What the card names is open now. */
    current?: boolean
    className?: string
    children?: ReactNode
    role?: "status" | "alert"
}

/** The one row of every card in a chat, 48px until its words wrap: a tile, a title, a muted line, one action. */
export function CardRow({
    icon,
    mark,
    title,
    detail,
    end,
    onOpen,
    openLabel,
    expanded,
    current = false,
    className,
    children,
    role,
}: CardRowProps) {
    return (
        <div
            data-slot="card-row"
            role={role}
            className={cn(
                "min-w-0 overflow-clip rounded-lg border border-solid border-border bg-card",
                className,
            )}
        >
            <div
                className={cn(
                    "group/card-row relative flex min-h-11.5 min-w-0 flex-wrap items-center gap-2 px-[7px] py-[5px] transition-colors duration-[var(--duration-fast)] sm:gap-3",
                    onOpen && "hover:bg-accent",
                    current && "bg-accent",
                )}
            >
                {onOpen ? (
                    <button
                        type="button"
                        aria-label={openLabel}
                        aria-expanded={expanded}
                        aria-current={current || undefined}
                        onClick={onOpen}
                        className="focus-ring-inset absolute inset-0 cursor-pointer rounded-[inherit] border-0 bg-transparent p-0"
                    />
                ) : null}
                {mark ?? (icon ? <IconTile size={32}>{icon}</IconTile> : null)}
                <span className="flex min-w-0 grow basis-28 flex-col">
                    <span className="line-clamp-2 min-w-0 text-label wrap-anywhere text-foreground">
                        {title}
                    </span>
                    {detail ? (
                        <span className="line-clamp-2 min-w-0 text-meta wrap-anywhere text-muted-foreground">
                            {detail}
                        </span>
                    ) : null}
                </span>
                {end ? (
                    <span className="ml-auto flex shrink-0 items-center gap-2">{end}</span>
                ) : null}
            </div>
            {children}
        </div>
    )
}
