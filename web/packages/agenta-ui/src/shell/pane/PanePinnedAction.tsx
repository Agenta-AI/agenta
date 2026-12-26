import type {ReactNode} from "react"

import {PART} from "../../composed/layout/part-metrics"
import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"

import {PaneFooter} from "./PaneFooter"

export type PanePinnedActionProps = {
    icon: ReactNode
    label: string
    /** Off, with this line over the button. */
    disabledReason?: string
    /** Over the button, in place of the reason (a lock banner). */
    notice?: ReactNode
} & (
    | {onSelect: () => void; menu?: never}
    /** `menu` are `DropdownMenuItem` rows. */
    | {menu: ReactNode; onSelect?: never}
)

/** The one primary of a phone list ("Add skill"), full width at the foot of the screen. */
export function PanePinnedAction({
    icon,
    label,
    disabledReason,
    notice,
    onSelect,
    menu,
}: PanePinnedActionProps) {
    const button = (
        <Button
            disabled={Boolean(disabledReason)}
            onClick={onSelect}
            className={cn("gap-2", PART.touch)}
        >
            {icon}
            {label}
        </Button>
    )
    return (
        <PaneFooter
            plain
            notice={
                notice ??
                (disabledReason ? (
                    <span className="text-meta text-muted-foreground">{disabledReason}</span>
                ) : undefined)
            }
        >
            {menu ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
                    <DropdownMenuContent align="center">{menu}</DropdownMenuContent>
                </DropdownMenu>
            ) : (
                button
            )}
        </PaneFooter>
    )
}
