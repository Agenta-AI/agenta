import {forwardRef, type ReactElement, type ReactNode} from "react"

import {SimpleTooltip} from "@agenta/ui/composed"
import {CaretDownIcon as CaretDown} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {X} from "@phosphor-icons/react"

import {ComposerTip} from "./ComposerTip"

/** The chip's name as a menu trigger: a caret, and a press that opens the host's list. */
export interface ComposerChipMenu {
    /** The trigger's accessible name ("Agent: X. Change the agent"). */
    label: string
    /** Omit when the host's popover sets `aria-expanded` on the trigger itself. */
    expanded?: boolean
    onClick?: () => void
    /** Wraps the trigger for a host whose popover takes its trigger as a child. */
    wrap?: (trigger: ReactElement) => ReactNode
}

/** Remove from the chip: the tile turns into × on desktop, a trailing × on touch. */
export interface ComposerChipRemove {
    label: string
    /** The tooltip on the tile. */
    tip?: string
    /** Key caps after the tooltip, for a key that removes the chip too. */
    tipKeys?: string[]
    onRemove: () => void
}

export interface ComposerChipProps {
    /** An agent's own 16px tile, or a bare 12px icon. */
    mark: ReactNode
    name: string
    /** Set to make the name open a list (switch the agent); omit for a fixed chip. */
    menu?: ComposerChipMenu
    remove?: ComposerChipRemove
    /** Touch, or a phone: no hover to turn the tile into ×. */
    touch?: boolean
}

/** The composer chip: a 16px tile and a name, with an optional list menu and remove. */
export const ComposerChip = forwardRef<HTMLButtonElement, ComposerChipProps>(function ComposerChip(
    {mark, name, menu, remove, touch = false},
    ref,
) {
    const shownName = (
        <SimpleTooltip title={name} onlyWhenCut>
            <span className={cn("min-w-0 truncate", touch ? LIFT.detail : LIFT.meta)}>{name}</span>
        </SimpleTooltip>
    )
    const trigger = menu ? (
        <button
            ref={ref}
            type="button"
            onClick={menu.onClick}
            aria-haspopup="listbox"
            aria-expanded={menu.expanded}
            aria-label={menu.label}
            className="inline-flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-1 font-medium text-inherit focus-ring"
        >
            {shownName}
            {/* The span turns, so the caret's own nudge turns with it. On a phone × takes its place. */}
            <span
                className={cn(
                    "ag-caret flex shrink-0 text-muted-foreground",
                    remove && "in-data-[phone-scale]:hidden",
                )}
            >
                <CaretDown aria-hidden className="size-3" />
            </span>
        </button>
    ) : null

    return (
        <span
            data-composer-chip=""
            className={cn(
                "inline-flex min-w-0 max-w-full items-center rounded-sm bg-secondary pr-1 pl-2 text-foreground",
                touch ? "h-8 text-label leading-4" : "h-6 text-meta",
            )}
        >
            {remove && !touch ? (
                <RemoveTile mark={mark} {...remove} />
            ) : (
                <span className="flex shrink-0">{mark}</span>
            )}
            {trigger ? (
                (menu?.wrap?.(trigger) ?? trigger)
            ) : (
                <span className="flex min-w-0 px-1 font-medium">{shownName}</span>
            )}
            {remove && touch ? (
                <button
                    type="button"
                    onClick={remove.onRemove}
                    aria-label={remove.label}
                    className="relative flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground after:absolute after:-inset-2.5 after:content-['']"
                >
                    <X size={12} aria-hidden />
                </button>
            ) : null}
        </span>
    )
})

/** The tile as a remove button: hover or focus turns its mark into ×. */
function RemoveTile({mark, label, tip, tipKeys, onRemove}: {mark: ReactNode} & ComposerChipRemove) {
    const tile = (
        <button
            type="button"
            onClick={onRemove}
            aria-label={label}
            className="group/tile relative flex size-4 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-sm border-0 bg-transparent p-0 focus-ring"
        >
            <span className="flex size-4 items-center justify-center transition-[opacity,transform] duration-fast group-hover/tile:scale-60 group-hover/tile:opacity-0 group-focus-visible/tile:scale-60 group-focus-visible/tile:opacity-0 motion-reduce:transition-none">
                {mark}
            </span>
            <span
                aria-hidden
                className="absolute inset-0 flex scale-60 items-center justify-center rounded-sm bg-foreground/10 text-foreground opacity-0 transition-[opacity,transform] duration-fast group-hover/tile:scale-100 group-hover/tile:opacity-100 group-focus-visible/tile:scale-100 group-focus-visible/tile:opacity-100 motion-reduce:transition-none"
            >
                <X size={10} />
            </span>
        </button>
    )
    return (
        <ComposerTip title={tip} keys={tipKeys} align="start">
            {tile}
        </ComposerTip>
    )
}
