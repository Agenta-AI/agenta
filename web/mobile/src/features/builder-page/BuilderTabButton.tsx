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

/** One tab of the strip: name (cut with an ellipsis, full on hover), dot, close. */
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
            title={hoverLine}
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
                "focus-ring flex h-control-sm min-w-30 max-w-50 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm pl-2 pr-1 text-label",
                active
                    ? "bg-selected text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
        >
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {tab.dot ? (
                <span
                    data-testid="builder-tab-dot"
                    role="img"
                    aria-label={t("builder.page.changedByBuilder")}
                    className="size-1.5 shrink-0 rounded-round bg-info"
                />
            ) : null}
            <SimpleTooltip title={t("builder.page.closeTab", {name: label})}>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("builder.page.closeTab", {name: label})}
                    onClick={(event) => {
                        event.stopPropagation()
                        onClose?.()
                    }}
                    className="shrink-0"
                >
                    <X aria-hidden />
                </Button>
            </SimpleTooltip>
        </div>
    )
}
