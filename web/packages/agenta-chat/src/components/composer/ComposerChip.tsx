import {forwardRef, type ReactElement, type ReactNode} from "react"

import {Kbd, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {CaretDown, X} from "@phosphor-icons/react"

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
    /** The tooltip on the tile; it names the Backspace key beside it. */
    tip?: string
    onRemove: () => void
}

export interface ComposerChipProps {
    /** The 16px tile: an agent's own mark, or a product icon. */
    mark: ReactNode
    name: string
    /** Set to make the name open a list (switch the agent); omit for a fixed chip. */
    menu?: ComposerChipMenu
    remove?: ComposerChipRemove
    /** A tooltip on a fixed chip's name (what the chip means). */
    nameTip?: string
    touch?: boolean
}

/**
 * The composer's one chip (design `.rc-chip.is-agent`): a 16px tile, the name, and two optional
 * states — a name that opens a list, and a remove on the tile (or a trailing × on touch).
 */
export const ComposerChip = forwardRef<HTMLButtonElement, ComposerChipProps>(function ComposerChip(
    {mark, name, menu, remove, nameTip, touch = false},
    ref,
) {
    const nameClass = "min-w-0 truncate"
    const trigger = menu ? (
        <button
            ref={ref}
            type="button"
            onClick={menu.onClick}
            aria-haspopup="listbox"
            aria-expanded={menu.expanded}
            aria-label={menu.label}
            className="inline-flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-1.5 font-medium text-inherit focus-ring"
        >
            <span className={nameClass}>{name}</span>
            {touch ? null : <CaretDown aria-hidden className="ag-caret size-3 shrink-0" />}
        </button>
    ) : null

    return (
        <span
            data-composer-chip=""
            className="inline-flex h-6 min-w-0 max-w-full items-center rounded-sm bg-secondary pl-1 text-meta text-foreground"
        >
            {remove && !touch ? (
                <RemoveTile mark={mark} {...remove} />
            ) : (
                <span className="flex size-4 shrink-0">{mark}</span>
            )}
            {trigger ? (
                (menu?.wrap?.(trigger) ?? trigger)
            ) : (
                <NameTip tip={nameTip}>
                    <span className={`${nameClass} px-1.5 font-medium`}>{name}</span>
                </NameTip>
            )}
            {remove && touch ? (
                <button
                    type="button"
                    onClick={remove.onRemove}
                    aria-label={remove.label}
                    className="relative mr-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground after:absolute after:-inset-2.5 after:content-['']"
                >
                    <X size={12} aria-hidden />
                </button>
            ) : null}
        </span>
    )
})

function NameTip({tip, children}: {tip?: string; children: ReactElement}) {
    if (!tip) return children
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>{children}</TooltipTrigger>
                <TooltipContent>{tip}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}

/** The tile as a remove button: hover or focus turns its mark into ×. */
function RemoveTile({mark, label, tip, onRemove}: {mark: ReactNode} & ComposerChipRemove) {
    const tile = (
        <button
            type="button"
            onClick={onRemove}
            aria-label={label}
            className="group/tile relative flex size-4 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-sm border-0 bg-transparent p-0 focus-ring"
        >
            <span className="flex size-4 transition-[opacity,transform] duration-fast group-hover/tile:scale-60 group-hover/tile:opacity-0 group-focus-visible/tile:scale-60 group-focus-visible/tile:opacity-0 motion-reduce:transition-none">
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
    if (!tip) return tile
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>{tile}</TooltipTrigger>
                <TooltipContent>
                    <span className="flex items-center gap-1.5">
                        {tip}
                        <Kbd>⌫</Kbd>
                    </span>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
