import {useState} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"

import {RowMenuItems} from "../../composed/controls/row-menu"
import {DotsIcon} from "../../icons/dots-icons"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"

import {PaneIconButton} from "./PaneIconButton"
import type {PaneAction, PaneMenuItem} from "./types"

export const asMenuItem = (action: PaneAction): PaneMenuItem => ({
    key: action.key,
    label: action.label,
    icon: action.icon,
    onSelect: action.onSelect,
    disabledReason: action.disabledReason,
})

/** The ··· of the bar and of a view header. */
export function PaneMoreMenu({
    items,
    disabledReason,
}: {
    items: readonly PaneMenuItem[]
    /** Off, and why. The button stays mounted and focusable, so a closing menu returns to it. */
    disabledReason?: string
}) {
    const t = useT(paneCatalog)
    const [open, setOpen] = useState(false)
    // Closed for real: else it would open by itself once it is on again.
    if (open && disabledReason) setOpen(false)
    return (
        <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !disabledReason)}>
            <span className="inline-flex shrink-0">
                <DropdownMenuTrigger asChild>
                    <PaneIconButton
                        label={t("ui.pane.moreActions")}
                        disabledReason={disabledReason}
                    >
                        <DotsIcon aria-hidden />
                    </PaneIconButton>
                </DropdownMenuTrigger>
            </span>
            <DropdownMenuContent align="end" className="min-w-50">
                <RowMenuItems items={items} />
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
