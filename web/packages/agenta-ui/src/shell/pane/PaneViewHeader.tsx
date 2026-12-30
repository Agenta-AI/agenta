import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {ArrowLeftIcon, CircleNotchIcon} from "@phosphor-icons/react"

import {LoadingButton} from "../../composed/controls/loading-button"
import {cn} from "../../foundation/utils/cn"
import {Badge} from "../../primitives/badge"
import {SkeletonBlock} from "../../primitives/skeleton"
import {PhoneScreenHeader} from "../phone/PhoneScreenHeader"

import {usePaneLayout} from "./layoutContext"
import {PANE} from "./pane-metrics"
import {crumbText, PaneBreadcrumb} from "./PaneBreadcrumb"
import {PaneIconButton} from "./PaneIconButton"
import {isNarrowPane} from "./paneMode"
import {asMenuItem, PaneMoreMenu} from "./PaneMoreMenu"
import {PaneSaveIndicator} from "./PaneSaveIndicator"
import type {PaneAction, PaneCrumb, PaneCrumbTitle, PaneMenuItem, PaneSaveStatus} from "./types"

export interface PaneViewHeaderProps {
    /** Root first; the last one is the current view. */
    crumbs: readonly PaneCrumb[]
    /** Absent: the current view has no level above it (the Builder's chat title). */
    onBack?: () => void
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
    /** The ··· shows with or without rows, off, with this tooltip. */
    menuDisabledReason?: string
    /** On a phone, where no bar shows it: before the actions. */
    saveStatus?: PaneSaveStatus
    /** The view's own controls after the actions (a search field, a menu). They show at every width. */
    trailing?: ReactNode
    /** "fill": the view uses the whole page, not the 760px column (a file list with columns). */
    width?: "column" | "fill"
}

/** The one header of a view: back, the path, then its actions and its ··· menu. */
export function PaneViewHeader({
    crumbs,
    onBack,
    actions = [],
    menu = [],
    menuDisabledReason,
    saveStatus,
    trailing,
    width = "column",
}: PaneViewHeaderProps) {
    const t = useT(paneCatalog)
    const layout = usePaneLayout()
    const parent = crumbs.at(-2)
    const parentName = parent ? crumbText(parent.title) : null
    const backLabel = parentName ? t("ui.pane.backTo", {title: parentName}) : t("ui.pane.back")

    const narrow = isNarrowPane(layout)
    const shown = narrow ? actions.slice(0, 1) : actions
    const rows = [...(narrow ? actions.slice(1).map(asMenuItem) : []), ...menu]
    const more = rows.length > 0 || Boolean(menuDisabledReason)
    // The glyph of a last icon, and the edge of a last button, end at 16px.
    const iconLast = more || narrow || Boolean(trailing) || shown.at(-1)?.display === "icon"
    const tools =
        shown.length > 0 || more || trailing ? (
            <div
                className={cn(
                    PANE.icons,
                    "ml-auto",
                    // 44px from icon to icon.
                    layout.kind === "phone" ? "gap-5" : iconLast && "-mr-1",
                )}
            >
                {shown.map((action) => (
                    // No room for a label in a narrow pane.
                    <PaneHeaderAction
                        key={action.key}
                        action={
                            narrow && action.icon && action.display !== "status"
                                ? {...action, display: "icon"}
                                : action
                        }
                    />
                ))}
                {trailing}
                {more ? <PaneMoreMenu items={rows} disabledReason={menuDisabledReason} /> : null}
            </div>
        ) : null

    const current = crumbs.at(-1)
    if (layout.kind === "phone")
        return (
            <PhoneScreenHeader
                title={current ? <PhoneTitle title={current.title} /> : null}
                backTitle={parentName ?? undefined}
                backLabel={backLabel}
                onBack={onBack}
                trailing={
                    saveStatus || tools ? (
                        <>
                            {saveStatus ? <PaneSaveIndicator status={saveStatus} /> : null}
                            {tools}
                        </>
                    ) : null
                }
            />
        )
    return (
        <div
            data-slot="pane-view-header"
            className={cn(
                "box-border flex min-w-0 shrink-0 items-center gap-1",
                width === "column" && PANE.column,
                PANE.header,
            )}
        >
            {onBack ? (
                <PaneIconButton label={backLabel} onClick={onBack} className="-ml-1">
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

/** One action of a header, for a view that draws its own `trailing` tools. */
export function PaneHeaderAction({action}: {action: PaneAction}) {
    switch (action.display) {
        case "status":
            return (
                <Badge
                    role="status"
                    variant="default"
                    icon={<CircleNotchIcon aria-hidden className="animate-spin" />}
                >
                    {action.label}
                </Badge>
            )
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
                <LoadingButton
                    variant="ghost"
                    size="compact"
                    className="text-foreground [&_svg:not([class*='size-'])]:size-3.5"
                    aria-pressed={action.pressed}
                    disabledReason={action.disabledReason}
                    loading={action.busy}
                    onClick={action.onSelect}
                >
                    {action.icon}
                    {action.label}
                </LoadingButton>
            )
    }
}
