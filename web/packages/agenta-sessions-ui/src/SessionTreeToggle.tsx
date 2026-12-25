import type {MouseEvent} from "react"

import {formatNumber, useT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {SimpleTooltip} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/styles"
import {Button} from "@agenta/ui/ui"
import {CaretDownIcon} from "@phosphor-icons/react"

/**
 * A parent row's control: the caret that hides or shows the sessions it started, and their count
 * while they are hidden. The caret shows on the row's hover (`group/tree`) and stays while closed.
 */
export const SessionTreeToggle = ({
    collapsed,
    count,
    talking = false,
    onToggle,
    className,
}: {
    collapsed: boolean
    /** Every session under this row. */
    count: number
    /** Collapsed, and a session under it runs: its line is hidden, so the toggle shows it. */
    talking?: boolean
    onToggle: () => void
    className?: string
}) => {
    const t = useT(sessionsRowsCatalog)
    const label = collapsed
        ? t("sessions.rows.showStartedSessions")
        : t("sessions.rows.hideStartedSessions")
    return (
        <span className={cn("relative z-[1] flex shrink-0 items-center gap-1", className)}>
            {collapsed ? (
                <span className="flex items-center gap-1 rounded-sm bg-secondary px-1 text-caption tabular-nums text-muted-foreground">
                    {talking ? (
                        <span
                            role="img"
                            aria-label={t("sessions.rows.hiddenSessionRunning")}
                            title={t("sessions.rows.hiddenSessionRunning")}
                            className="size-1.5 rounded-round bg-success motion-safe:animate-pulse"
                        />
                    ) : null}
                    {formatNumber(count)}
                </span>
            ) : null}
            <SimpleTooltip title={label}>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={label}
                    aria-expanded={!collapsed}
                    onClick={(event: MouseEvent) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onToggle()
                    }}
                    className={cn(
                        "text-muted-foreground hover:bg-accent hover:text-foreground",
                        !collapsed &&
                            "pointer-fine:opacity-0 pointer-fine:focus-visible:opacity-100 pointer-fine:group-hover/tree:opacity-100",
                    )}
                >
                    <CaretDownIcon
                        aria-hidden
                        className={cn(
                            "transition-transform duration-[var(--duration-base)] motion-reduce:transition-none",
                            collapsed && "-rotate-90",
                        )}
                    />
                </Button>
            </SimpleTooltip>
        </span>
    )
}
