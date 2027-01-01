import type {ReactNode} from "react"

import type {DriveSortKey} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {Segmented} from "@agenta/ui/composed"
import {CheckIcon} from "@agenta/ui/icons"
import {BottomSheet} from "@agenta/ui/phone"
import {LIFT} from "@agenta/ui/styles"
import {cn, MENU_ITEM} from "@agenta/ui/ui"
import {ListIcon, SquaresFourIcon} from "@phosphor-icons/react"

import {sortKeyText, type DriveViewOptions} from "./DriveMenus"

/** A phone's rows have no Kind column, so it is not offered. */
const SORT_KEYS: readonly DriveSortKey[] = ["name", "modified", "size"]

function SheetRow({
    role,
    checked,
    onPick,
    children,
}: {
    role: "radio" | "checkbox"
    checked: boolean
    onPick: () => void
    children: ReactNode
}) {
    return (
        <button
            type="button"
            role={role}
            aria-checked={checked}
            onClick={onPick}
            className={cn(
                MENU_ITEM,
                "focus-ring-inset border-0 bg-transparent px-3 text-left font-[inherit] active:bg-accent",
            )}
        >
            <span className={cn("flex-1", LIFT.label)}>{children}</span>
            {checked ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
        </button>
    )
}

/** The phone's More of a folder. */
export function DriveViewSheet({
    open,
    onOpenChange,
    options,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    options: DriveViewOptions
}) {
    const t = useT(driveBrowserCatalog, driveExplorerCatalog)
    const sortLabel = t("entityUi.driveBrowser.sortBy")
    return (
        <BottomSheet
            open={open}
            onOpenChange={onOpenChange}
            title={t("entityUi.driveExplorer.viewOptions")}
            hideClose
        >
            <div className="px-4 pb-4 pt-1">
                <Segmented
                    block
                    size="lg"
                    value={options.view}
                    onChange={(value) => options.setView(value === "grid" ? "grid" : "list")}
                    options={[
                        {
                            value: "list",
                            label: t("entityUi.driveBrowser.list"),
                            icon: <ListIcon aria-hidden className="size-4" />,
                        },
                        {
                            value: "grid",
                            label: t("entityUi.driveBrowser.grid"),
                            icon: <SquaresFourIcon aria-hidden className="size-4" />,
                        },
                    ]}
                />
            </div>
            <div role="radiogroup" aria-label={sortLabel} className="flex flex-col px-1">
                <span className="px-3 pb-1 pt-2 text-meta text-muted-foreground">{sortLabel}</span>
                {SORT_KEYS.map((key) => (
                    <SheetRow
                        key={key}
                        role="radio"
                        checked={options.sort.key === key}
                        onPick={() => options.pickSort(key)}
                    >
                        {sortKeyText(key)}
                    </SheetRow>
                ))}
            </div>
            <div role="separator" className="mx-2 my-1 h-px bg-border" />
            <div className="flex flex-col px-1">
                <SheetRow
                    role="checkbox"
                    checked={options.showHidden}
                    onPick={options.toggleHidden}
                >
                    {t("entityUi.driveExplorer.showHiddenFiles")}
                </SheetRow>
                <SheetRow
                    role="checkbox"
                    checked={options.showTemporary}
                    onPick={options.toggleTemporary}
                >
                    {t("entityUi.driveExplorer.showTemporaryFiles")}
                </SheetRow>
            </div>
        </BottomSheet>
    )
}
