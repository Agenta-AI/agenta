import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {
    AppWindow,
    Folder,
    Gear,
    Lightning,
    Robot,
    Wrench,
    X,
    type Icon,
} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {builderTabKey, type BuilderTab, type BuilderTabKind} from "./builderTabs"
import {PrivateMark} from "./PrivateMark"

/** The ids that tie the active builder tab to the pane content below it. */
export const BUILDER_TAB_ID = "builder-tab-active"
export const BUILDER_TAB_PANEL_ID = "builder-tab-panel"

export const BUILDER_TAB_ICONS: Record<BuilderTabKind, Icon> = {
    agent: Robot,
    automation: Lightning,
    tool: Wrench,
    app: AppWindow,
    files: Folder,
    settings: Gear,
}

/** One tab of the strip: icon, name (cut with an ellipsis, full on hover), lock, dot, close. */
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
    const KindIcon = BUILDER_TAB_ICONS[tab.kind]
    return (
        <div
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            title={label}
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
            <KindIcon
                aria-hidden
                size={14}
                className={cn("shrink-0", !active && "text-muted-foreground")}
            />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {tab.kind === "agent" ? <PrivateMark agentId={tab.id} /> : null}
            {tab.dot ? (
                <span
                    data-testid="builder-tab-dot"
                    role="img"
                    aria-label={t("builder.page.changedByBuilder")}
                    className="size-1.5 shrink-0 rounded-round bg-primary"
                />
            ) : null}
            <button
                type="button"
                aria-label={t("builder.page.closeTab", {name: label})}
                title={t("builder.page.closeTab", {name: label})}
                onClick={(event) => {
                    event.stopPropagation()
                    onClose?.()
                }}
                className="focus-ring flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
                <X aria-hidden size={12} />
            </button>
        </div>
    )
}
