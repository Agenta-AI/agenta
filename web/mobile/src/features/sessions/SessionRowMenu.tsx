import type {ReactNode} from "react"

import {
    isMenuDivider,
    useDeferredMenuSelect,
    type MenuSelect,
    type SessionMenuEntry,
} from "@agenta/sessions-ui"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {DotsThree} from "@phosphor-icons/react"

/**
 * A session row's kebab — the shared verbs (rename, pin, archive, delete, and an automation
 * row's own) as this list's only per-row control.
 *
 * The entries arrive already resolved by `useSessionRowMenu`, so this never learns what a verb
 * means; it renders the neutral shape and hands the key back. `useDeferredMenuSelect` is what
 * lets "Rename" work: the row's editor must not mount inside the menu's focus trap, so a select
 * that returns a function has it run once the menu has closed.
 */
export const SessionRowMenu = ({
    entries,
    onSelect,
    label,
    trigger,
    align = "end",
}: {
    entries: SessionMenuEntry[]
    onSelect: MenuSelect
    /** Names the session, so a screen reader hears which row's actions these are. */
    label: string
    /** Replaces the row kebab (the builder chat title). Must forward a ref. */
    trigger?: ReactNode
    /** The menu edge that lines up with the trigger: `start` under a title on the left. */
    align?: "start" | "end"
}) => {
    const {handleSelect, handleCloseAutoFocus} = useDeferredMenuSelect(onSelect)

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                {trigger ?? (
                    <Button
                        type="button"
                        // The automations list row's kebab, to the class: same 24px box, same glyph
                        // size, same hover. The two tables share a last column.
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Actions for ${label}`}
                        className={`text-muted-foreground`}
                    >
                        {/* `size-3.5` as a CLASS, not a `size` prop: the button's own
                        `[&_svg:not([class*='size-'])]:size-3` wins over the attribute, so the prop
                        silently rendered 12px. Three dots also read smaller than a glyph that
                        fills its box, so 14 is what matches by eye. */}
                        <DotsThree aria-hidden className="size-3.5" />
                    </Button>
                )}
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align={align}
                className="w-popover-sm"
                onCloseAutoFocus={handleCloseAutoFocus}
            >
                {entries.map((entry, index) =>
                    isMenuDivider(entry) ? (
                        <DropdownMenuSeparator key={`divider-${index}`} />
                    ) : (
                        <DropdownMenuItem
                            key={entry.key}
                            disabled={entry.disabled}
                            variant={entry.danger ? "destructive" : "default"}
                            onSelect={() => handleSelect(entry.key)}
                        >
                            {entry.icon ? (
                                <span className="flex shrink-0 items-center">{entry.icon}</span>
                            ) : null}
                            {entry.label}
                        </DropdownMenuItem>
                    ),
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
