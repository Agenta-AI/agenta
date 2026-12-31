import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {X} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {builderTabKey, type BuilderTab} from "./builderTabs"
import {useTabHoverLine} from "./useTabHoverLine"

/** The ids that tie the active builder tab to the pane content below it. */
export const BUILDER_TAB_ID = "builder-tab-active"
export const BUILDER_TAB_PANEL_ID = "builder-tab-panel"

/** One tab of the strip: dot, name (faded when cut, full on hover), close on hover. */
export const BuilderTabButton = ({
    tab,
    label,
    active,
    onActivate,
    onClose,
}: {
    tab: BuilderTab
    label: string
    active: boolean
    onActivate?: () => void
    onClose?: () => void
}) => {
    const t = useT(builderPageCatalog)
    const hoverLine = useTabHoverLine(tab.kind === "agent" ? tab.id : null, label)
    return (
        <div
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            data-tab-key={builderTabKey(tab)}
            id={active ? BUILDER_TAB_ID : undefined}
            aria-controls={active ? BUILDER_TAB_PANEL_ID : undefined}
            onClick={onActivate}
            onKeyDown={(event) => {
                // Keys on the close button are the button's own.
                if (event.target !== event.currentTarget) return
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    onActivate?.()
                }
            }}
            className={cn(
                // Sized to the name, 72 to 200 px; the strip scrolls when the tabs do not fit.
                "group/tab focus-ring relative box-border flex h-control-sm min-w-18 max-w-50 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-label",
                active
                    ? "bg-selected text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
        >
            {tab.dot ? (
                <span
                    data-testid="builder-tab-dot"
                    role="img"
                    aria-label={t("builder.page.changedByBuilder")}
                    className="size-1.5 shrink-0 rounded-round bg-info"
                />
            ) : null}
            {/* The name runs to the tab's edge: a cut name fades out there, and under the close button while it shows. */}
            <SimpleTooltip title={hoverLine}>
                <span
                    className={cn(
                        "-mr-2.5 min-w-0 flex-1 overflow-hidden whitespace-nowrap pr-4",
                        "[mask-image:linear-gradient(to_right,#000_calc(100%-16px),transparent)]",
                        "group-hover/tab:[mask-image:linear-gradient(to_right,#000_calc(100%-34px),transparent_calc(100%-26px))]",
                        "group-has-[:focus-visible]/tab:[mask-image:linear-gradient(to_right,#000_calc(100%-34px),transparent_calc(100%-26px))]",
                        "[@media(hover:none)]:[mask-image:linear-gradient(to_right,#000_calc(100%-34px),transparent_calc(100%-26px))]",
                    )}
                >
                    {label}
                </span>
            </SimpleTooltip>
            {/* Over the name's end, so it takes no room while hidden. */}
            <span className="absolute inset-y-0 right-1 flex items-center">
                <SimpleTooltip title={t("builder.page.closeTab", {name: label})}>
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("builder.page.closeTab", {name: label})}
                        onClick={(event) => {
                            event.stopPropagation()
                            onClose?.()
                        }}
                        // Shows on hover or keyboard focus; always on touch screens.
                        className="opacity-0 focus-visible:opacity-100 group-hover/tab:opacity-100 [@media(hover:none)]:opacity-100"
                    >
                        <X aria-hidden />
                    </Button>
                </SimpleTooltip>
            </span>
        </div>
    )
}
