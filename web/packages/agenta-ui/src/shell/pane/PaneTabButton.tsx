import type {KeyboardEvent} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {XIcon} from "@phosphor-icons/react"

import {SimpleTooltip} from "../../composed/feedback/simple-tooltip"
import {cn} from "../../foundation/utils/cn"
import {Badge} from "../../primitives/badge"
import {SkeletonBlock} from "../../primitives/skeleton"

import {PANE} from "./pane-metrics"
import type {PaneTab} from "./types"

export const paneTabId = (panelId: string, tabId: string) => `${panelId}-tab-${tabId}`

/** One tab of the bar: a Mark, the name, a badge, and the × or the unsaved dot in one slot. */
export function PaneTabButton<Id extends string>({
    tab,
    panelId,
    active,
    focusable,
    onActivate,
    onClose,
}: {
    tab: PaneTab<Id>
    panelId: string
    active: boolean
    focusable: boolean
    onActivate: () => void
    onClose?: () => void
}) {
    const t = useT(paneCatalog)
    const close = tab.closable ? onClose : undefined
    const dirty = tab.status === "dirty"
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        // Keys on the close button are the button's own.
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter" || event.key === " ") onActivate()
        else if (event.key === "Delete" && close) close()
        else return
        event.preventDefault()
    }
    const title = tab.tooltip?.title ?? tab.label
    // At rest only the open tab shows its ×; on another it comes over the end of the name.
    const overlay = Boolean(close) && !active && !dirty
    return (
        <div
            role="tab"
            id={paneTabId(panelId, tab.id)}
            data-pane-tab={tab.id}
            data-status={tab.status}
            aria-selected={active}
            aria-controls={active ? panelId : undefined}
            aria-label={
                tab.status === "loading"
                    ? t("ui.pane.loadingTab")
                    : [tab.label, tab.badge, dirty ? t("ui.pane.unsaved") : null]
                          .filter(Boolean)
                          .join(", ")
            }
            tabIndex={focusable ? 0 : -1}
            onClick={onActivate}
            onKeyDown={onKeyDown}
            className={cn(
                "group/tab focus-ring-inset relative box-border flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md text-foreground outline-none transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
                PANE.tab,
                tab.badge ? "max-w-full" : "max-w-[min(100%,11.25rem)]",
                active ? "bg-muted pl-2 font-medium" : "hover:bg-accent",
                active && (close || dirty ? "pr-1" : "pr-2"),
            )}
        >
            {tab.mark ? (
                <span aria-hidden className="flex shrink-0 [&_svg]:size-4">
                    {tab.mark}
                </span>
            ) : null}
            {tab.status === "loading" ? (
                <SkeletonBlock className="h-3 w-16" />
            ) : (
                <SimpleTooltip
                    side="bottom"
                    title={
                        tab.tooltip?.detail ? (
                            <>
                                <span className="block">{title}</span>
                                <span className="block">{tab.tooltip.detail}</span>
                            </>
                        ) : (
                            title
                        )
                    }
                >
                    <span
                        className={cn(
                            "min-w-0 truncate",
                            overlay &&
                                "[@media(hover:hover)]:group-hover/tab:[mask-image:linear-gradient(90deg,#000_calc(100%-1.5rem),transparent_calc(100%-0.75rem))]",
                        )}
                    >
                        {tab.label}
                    </span>
                </SimpleTooltip>
            )}
            {tab.badge ? (
                // Cut before the name, and only in a tab as wide as the whole strip.
                <Badge variant="info" className="min-w-12 shrink-999">
                    <span className="truncate">{tab.badge}</span>
                </Badge>
            ) : null}
            {close || dirty ? (
                <span
                    className={cn(
                        "ml-0.5 grid shrink-0 grid-cols-[0.75rem] place-items-center",
                        overlay && "[@media(hover:hover)]:absolute [@media(hover:hover)]:right-1",
                        // No hover on touch: the dot and the × stand side by side.
                        close &&
                            dirty &&
                            "[@media(hover:none)]:grid-cols-[0.75rem_0.75rem] [@media(hover:none)]:gap-1.5",
                    )}
                >
                    {dirty ? (
                        <SimpleTooltip title={t("ui.pane.unsaved")} side="bottom">
                            <span
                                data-testid="pane-tab-dirty"
                                className={cn(
                                    "col-start-1 row-start-1 flex size-3 items-center justify-center",
                                    close &&
                                        "[@media(hover:hover)]:group-hover/tab:hidden [@media(hover:hover)]:group-has-[button:focus-visible]/tab:hidden",
                                )}
                            >
                                <span className="size-1.5 rounded-round bg-foreground" />
                            </span>
                        </SimpleTooltip>
                    ) : null}
                    {close ? (
                        <SimpleTooltip
                            title={t("ui.pane.closeTab", {name: tab.label})}
                            side="bottom"
                        >
                            <button
                                type="button"
                                // Hidden until hover: the keyboard closes with Delete.
                                tabIndex={active ? undefined : -1}
                                aria-label={t("ui.pane.closeTab", {name: tab.label})}
                                onClick={(event) => {
                                    event.stopPropagation()
                                    close()
                                }}
                                className={cn(
                                    "relative col-start-1 row-start-1 flex size-3 cursor-pointer items-center justify-center rounded-xs border-0 bg-transparent p-0 text-muted-foreground outline-none hover:text-foreground focus-ring",
                                    // A 24px target; on another tab 16px, as a click beside it opens the tab.
                                    "after:absolute after:content-['']",
                                    active ? "after:-inset-1.5" : "after:-inset-0.5",
                                    "focus-visible:opacity-100 group-hover/tab:opacity-100",
                                    dirty
                                        ? "opacity-0 [@media(hover:none)]:col-start-2 [@media(hover:none)]:opacity-100"
                                        : active
                                          ? "opacity-100"
                                          : "opacity-0 [@media(hover:none)]:opacity-100",
                                )}
                            >
                                <XIcon aria-hidden className="size-3" />
                            </button>
                        </SimpleTooltip>
                    ) : null}
                </span>
            ) : null}
        </div>
    )
}
