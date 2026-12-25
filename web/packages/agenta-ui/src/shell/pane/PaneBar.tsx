import {useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {
    ArrowsInSimpleIcon,
    ArrowsOutSimpleIcon,
    PlusIcon,
    SidebarSimpleIcon,
} from "@phosphor-icons/react"

import {HoverMenuIcon, type HoverMenuItem} from "../../composed/controls/hover-menu-icon"
import {RowMenuItems} from "../../composed/controls/row-menu"
import {cn} from "../../foundation/utils/cn"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {Popover, PopoverContent, PopoverTrigger} from "../../primitives/popover"

import {usePaneFeatures} from "./features"
import {useIsPanePhone, usePaneLayout} from "./layoutContext"
import {PANE} from "./pane-metrics"
import {PaneIconButton} from "./PaneIconButton"
import {isNarrowPane} from "./paneMode"
import {asMenuItem, PaneMoreMenu} from "./PaneMoreMenu"
import {PaneSaveIndicator} from "./PaneSaveIndicator"
import {partSizeOf} from "./PaneShell"
import {PaneTabStrip} from "./PaneTabStrip"
import type {PaneAction, PaneMenuItem, PaneSaveStatus, PaneTab} from "./types"

/** "+". `label` is its tooltip and the menu's name ("Open an item"). */
export type PaneAddMenu =
    | {kind: "items"; label: string; items: readonly PaneMenuItem[]}
    /** A body of its own (a search). Call `close` after a pick. */
    | {kind: "panel"; label: string; children: (close: () => void) => ReactNode}

export interface PaneBarProps<Id extends string> {
    tabs: readonly PaneTab<Id>[]
    active: Id | null
    panelId: string
    onActivate: (id: Id) => void
    onCloseTab?: (id: Id) => void | Promise<unknown>
    /** "+". Drawn with the `addTab` feature. */
    add?: PaneAddMenu
    saveStatus?: PaneSaveStatus
    /** Before Full screen (Follow the builder). */
    actions?: readonly PaneAction[]
    /** Drawn with the `fullScreen` feature. `menu` opens when the pointer rests on the icon. */
    fullScreen?: {on: boolean; onToggle: () => void; menu?: readonly HoverMenuItem[]}
    /** The sidebar button. Default label: "Close the pane". */
    close?: {label?: string; onClose: () => void}
}

/** The one bar of the pane: tabs and "+" at the left, the save status and icons at the right. */
export function PaneBar<Id extends string>({
    tabs,
    active,
    panelId,
    onActivate,
    onCloseTab,
    add,
    saveStatus,
    actions = [],
    fullScreen,
    close,
}: PaneBarProps<Id>) {
    const t = useT(paneCatalog)
    const features = usePaneFeatures()
    const phone = useIsPanePhone()
    const full = features.fullScreen && features.wideLayout && !phone ? fullScreen : undefined
    const fullLabel = full?.on ? t("ui.pane.exitFullScreen") : t("ui.pane.fullScreen")
    const fullGlyph = full?.on ? (
        <ArrowsInSimpleIcon aria-hidden />
    ) : (
        <ArrowsOutSimpleIcon aria-hidden />
    )
    const fullIcon = full ? (
        <PaneIconButton label={fullLabel} pressed={full.on} onClick={full.onToggle}>
            {fullGlyph}
        </PaneIconButton>
    ) : null
    // A narrow pane keeps the first action and moves the rest into the ··· menu.
    const folds = isNarrowPane(usePaneLayout()) && actions.length > 0
    const shown = folds ? actions.slice(0, 1) : actions
    const rows: PaneMenuItem[] = folds
        ? [
              ...actions.slice(1).map(asMenuItem),
              ...(full
                  ? [
                        {
                            key: "full-screen",
                            label: fullLabel,
                            icon: fullGlyph,
                            onSelect: full.onToggle,
                        },
                        ...(full.menu ?? []),
                    ]
                  : []),
          ]
        : []
    const bar = useRef<HTMLDivElement>(null)
    return (
        <div
            ref={bar}
            data-slot="pane-bar"
            className={cn(
                "box-border flex min-w-0 shrink-0 items-center gap-1 border-0 border-b border-solid border-border-muted",
                PANE.bar,
            )}
        >
            <div className="flex min-w-0 flex-1 items-center gap-1">
                <PaneTabStrip
                    tabs={tabs}
                    active={active}
                    panelId={panelId}
                    onActivate={onActivate}
                    onClose={onCloseTab}
                />
                {add && features.addTab ? (
                    <AddMenu
                        menu={add}
                        focusOpened={() =>
                            bar.current
                                ?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
                                ?.focus({preventScroll: true})
                        }
                    />
                ) : null}
            </div>
            {saveStatus ? <PaneSaveIndicator status={saveStatus} /> : null}
            {shown.map((action) => (
                <PaneIconButton
                    key={action.key}
                    label={action.label}
                    pressed={action.pressed}
                    disabledReason={action.disabledReason}
                    onClick={action.onSelect}
                >
                    {action.icon}
                </PaneIconButton>
            ))}
            {rows.length > 0 ? (
                <PaneMoreMenu items={rows} />
            ) : full?.menu?.length ? (
                <HoverMenuIcon items={full.menu}>{fullIcon}</HoverMenuIcon>
            ) : (
                fullIcon
            )}
            {close ? (
                <PaneIconButton
                    label={close.label ?? t("ui.pane.closePane")}
                    onClick={close.onClose}
                >
                    <SidebarSimpleIcon aria-hidden mirrored />
                </PaneIconButton>
            ) : null}
        </div>
    )
}

function AddMenu({menu, focusOpened}: {menu: PaneAddMenu; focusOpened: () => void}) {
    const [open, setOpen] = useState(false)
    const picked = useRef(false)
    const layout = usePaneLayout()
    if (menu.kind === "items") {
        const items = menu.items.map((item) => ({
            ...item,
            onSelect: () => {
                picked.current = true
                item.onSelect()
            },
        }))
        return (
            <DropdownMenu>
                <span className="inline-flex shrink-0">
                    <DropdownMenuTrigger asChild>
                        <PaneIconButton label={menu.label} data-testid="pane-add">
                            <PlusIcon aria-hidden />
                        </PaneIconButton>
                    </DropdownMenuTrigger>
                </span>
                <DropdownMenuContent
                    align="start"
                    data-testid="pane-add-menu"
                    onCloseAutoFocus={(event) => {
                        // The focus goes to the opened tab: "+" can leave with the last item.
                        if (!picked.current) return
                        picked.current = false
                        event.preventDefault()
                        focusOpened()
                    }}
                >
                    <RowMenuItems items={items} />
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }
    return (
        <Popover open={open} onOpenChange={setOpen}>
            {/* The span keeps the tooltip's trigger and the popover's trigger apart. */}
            <span className="inline-flex shrink-0">
                <PopoverTrigger asChild>
                    <PaneIconButton label={menu.label} data-testid="pane-add">
                        <PlusIcon aria-hidden />
                    </PaneIconButton>
                </PopoverTrigger>
            </span>
            <PopoverContent
                align="start"
                collisionPadding={8}
                aria-label={menu.label}
                data-testid="pane-add-menu"
                // Drawn outside the pane, with its sizes.
                data-part-size={partSizeOf(layout)}
            >
                {menu.children(() => setOpen(false))}
            </PopoverContent>
        </Popover>
    )
}
