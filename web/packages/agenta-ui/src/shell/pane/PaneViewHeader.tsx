import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {ArrowLeftIcon, CircleNotchIcon} from "@phosphor-icons/react"

import {LoadingButton} from "../../composed/controls/loading-button"
import {RowMenuItems} from "../../composed/controls/row-menu"
import {SimpleTooltip} from "../../composed/feedback/simple-tooltip"
import {cn} from "../../foundation/utils/cn"
import {DotsIcon} from "../../icons/dots-icons"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {SkeletonBlock} from "../../primitives/skeleton"
import {PhoneScreenHeader} from "../phone/PhoneScreenHeader"

import {usePaneLayout} from "./layoutContext"
import {PANE} from "./pane-metrics"
import {crumbText, PaneBreadcrumb} from "./PaneBreadcrumb"
import {PaneIconButton} from "./PaneIconButton"
import {isNarrowPane} from "./paneMode"
import type {PaneAction, PaneCrumb, PaneCrumbTitle, PaneMenuItem} from "./types"

export interface PaneViewHeaderProps {
    /** Root first; the last one is the current view. */
    crumbs: readonly PaneCrumb[]
    /** Absent: the current view has no level above it (the Builder's chat title). */
    onBack?: () => void
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
}

const asMenuItem = (action: PaneAction): PaneMenuItem => ({
    key: action.key,
    label: action.label,
    icon: action.icon,
    onSelect: action.onSelect,
    disabledReason: action.disabledReason,
})

/** The one header of a view: back, the path, then its actions and its ··· menu. */
export function PaneViewHeader({crumbs, onBack, actions = [], menu = []}: PaneViewHeaderProps) {
    const t = useT(paneCatalog)
    const layout = usePaneLayout()
    const parent = crumbs.at(-2)
    const parentName = parent ? crumbText(parent.title) : null
    const backLabel = parentName ? t("ui.pane.backTo", {title: parentName}) : t("ui.pane.back")

    const narrow = isNarrowPane(layout)
    const shown = narrow ? actions.slice(0, 1) : actions
    const rows = [...(narrow ? actions.slice(1).map(asMenuItem) : []), ...menu]
    const tools =
        shown.length > 0 || rows.length > 0 ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
                {shown.map((action) => (
                    // No room for a label in a narrow pane.
                    <HeaderAction
                        key={action.key}
                        action={narrow && action.icon ? {...action, display: "icon"} : action}
                    />
                ))}
                {rows.length > 0 ? <HeaderMenu items={rows} /> : null}
            </div>
        ) : null

    const current = crumbs.at(-1)
    if (layout.kind === "phone")
        return (
            <PhoneScreenHeader
                title={current ? <PhoneTitle title={current.title} /> : null}
                hideTitle={current?.title.kind === "text" && current.title.hidden}
                backTitle={parentName ?? undefined}
                backLabel={backLabel}
                onBack={onBack}
                trailing={tools}
            />
        )
    return (
        <div
            data-slot="pane-view-header"
            className={cn(
                "box-border flex min-w-0 shrink-0 items-center gap-1",
                PANE.column,
                PANE.header,
            )}
        >
            {onBack ? (
                <PaneIconButton label={backLabel} onClick={onBack} className="-ml-1.5">
                    <ArrowLeftIcon aria-hidden />
                </PaneIconButton>
            ) : null}
            <PaneBreadcrumb crumbs={crumbs} />
            {tools}
        </div>
    )
}

function PhoneTitle({title}: {title: PaneCrumbTitle}): ReactNode {
    switch (title.kind) {
        case "text":
            return title.text
        case "loading":
            return <SkeletonBlock className="h-3.5 w-28" />
        case "menu":
            return <PaneBreadcrumb crumbs={[{key: "current", title}]} />
        case "node":
            return title.node
    }
}

function HeaderAction({action}: {action: PaneAction}) {
    const off = Boolean(action.disabledReason)
    switch (action.display) {
        case "icon":
            return (
                <PaneIconButton
                    label={action.label}
                    pressed={action.pressed}
                    disabledReason={action.disabledReason}
                    aria-busy={action.busy || undefined}
                    onClick={action.busy ? undefined : action.onSelect}
                >
                    {action.busy ? (
                        <CircleNotchIcon aria-hidden className="animate-spin" />
                    ) : (
                        action.icon
                    )}
                </PaneIconButton>
            )
        case "button":
            return (
                <SimpleTooltip title={action.disabledReason} side="bottom">
                    <LoadingButton
                        variant="ghost"
                        size="compact"
                        aria-pressed={action.pressed}
                        aria-disabled={off || undefined}
                        loading={action.busy}
                        onClick={off ? undefined : action.onSelect}
                        className={cn(off && "opacity-50")}
                    >
                        {action.icon}
                        {action.label}
                    </LoadingButton>
                </SimpleTooltip>
            )
    }
}

function HeaderMenu({items}: {items: readonly PaneMenuItem[]}) {
    const t = useT(paneCatalog)
    return (
        <DropdownMenu>
            <span className="inline-flex shrink-0">
                <DropdownMenuTrigger asChild>
                    <PaneIconButton label={t("ui.pane.moreActions")}>
                        <DotsIcon aria-hidden />
                    </PaneIconButton>
                </DropdownMenuTrigger>
            </span>
            <DropdownMenuContent align="end">
                <RowMenuItems items={items} />
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
