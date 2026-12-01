import type {ReactNode} from "react"

import {SimpleTooltip} from "@agenta/ui/composed"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {CaretDown} from "@phosphor-icons/react"

export interface SplitCaretItem {
    key: string
    icon: ReactNode
    label: string
    onSelect: () => void
}

/**
 * The small caret attached to the right of an icon button (the ghost split segment of
 * `DropdownButton`): a menu that opens on a click. The icon beside it keeps its own click. The
 * caret keeps the ghost button's pressed fill while the menu is open.
 */
export const SplitCaretMenu = ({
    label,
    items,
    testId,
}: {
    /** The caret's tooltip and accessible name. */
    label: string
    items: readonly SplitCaretItem[]
    testId?: string
}) => (
    <DropdownMenu>
        <SimpleTooltip title={label}>
            {/* Attached to the icon on its left: the row's 8 px gap is taken back. */}
            <span className="-ml-2 inline-flex shrink-0">
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon-compact"
                        aria-label={label}
                        data-testid={testId}
                        className="w-4 rounded-l-none"
                    >
                        <CaretDown aria-hidden size={12} />
                    </Button>
                </DropdownMenuTrigger>
            </span>
        </SimpleTooltip>
        <DropdownMenuContent align="end" className="min-w-56">
            {items.map((item) => (
                <DropdownMenuItem key={item.key} onSelect={item.onSelect} className="gap-2">
                    {item.icon}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
    </DropdownMenu>
)
