import type {ReactNode} from "react"

import {cn, MENU_ITEM} from "@agenta/ui/ui"

/** The rows under a picker's list, below a line ("Connect another app"). */
export const PickerActions = ({children}: {children: ReactNode}) => (
    <div className="shrink-0 border-0 border-t border-solid border-border-muted p-1">
        {children}
    </div>
)

export const PickerAction = ({
    icon,
    label,
    busy,
    onSelect,
}: {
    /** 16px. */
    icon: ReactNode
    label: string
    busy?: boolean
    onSelect: () => void
}) => (
    <button
        type="button"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={onSelect}
        className={cn(
            MENU_ITEM,
            "focus-ring border-0 bg-transparent text-left font-[inherit] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50 in-data-[part-size=phone]:min-h-11",
        )}
    >
        {icon}
        <span className="min-w-0 truncate">{label}</span>
    </button>
)
