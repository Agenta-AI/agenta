import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import uiTableCatalog from "@agenta/i18n/catalogs/ui.table"
import {SlidersHorizontal} from "@phosphor-icons/react"

import {Button} from "../../components/ui/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"

import {TABLE_ROW_HEIGHT, type TableDensity, type TableRowHeight} from "./tableView"

/** The value of a submenu, after its name. */
export const TableDisplaySubValue = ({children}: {children: string}) => (
    <span className="ml-auto truncate pl-2 font-normal text-muted-foreground">{children}</span>
)

/** A hint after a choice of a submenu. */
export const TableDisplayHint = ({children}: {children: string}) => (
    <span className="ml-auto pl-2 font-normal whitespace-nowrap text-muted-foreground">
        {children}
    </span>
)

/**
 * The Display menu of a table: density, the columns, the row height, and a reset of the column
 * widths. Every change applies at once. `afterDensity` adds a submenu of the table's own.
 */
export const TableDisplayMenu = ({
    density,
    rowHeight,
    hiddenCount,
    columns,
    afterDensity,
    onDensity,
    onRowHeight,
    onResetWidths,
}: {
    density: TableDensity
    rowHeight: TableRowHeight
    hiddenCount: number
    /** The Columns submenu's content. */
    columns: ReactNode
    afterDensity?: ReactNode
    onDensity: (density: TableDensity) => void
    onRowHeight: (height: TableRowHeight) => void
    onResetWidths: () => void
}) => {
    const t = useT(uiTableCatalog)
    const densityName = (value: TableDensity) =>
        value === "compact" ? t("ui.table.densityCompact") : t("ui.table.densityComfortable")
    const heightName = (value: TableRowHeight) =>
        value === "short" ? t("ui.table.rowHeightShort") : t("ui.table.rowHeightTall")

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline">
                    <SlidersHorizontal aria-hidden />
                    {t("ui.table.display")}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-62">
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        {t("ui.table.density")}
                        <TableDisplaySubValue>{densityName(density)}</TableDisplaySubValue>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-70">
                        <DropdownMenuRadioGroup
                            value={density}
                            onValueChange={(value) => onDensity(value as TableDensity)}
                        >
                            <DropdownMenuRadioItem value="comfortable">
                                <span className="flex w-full">
                                    {densityName("comfortable")}
                                    <TableDisplayHint>
                                        {t("ui.table.densityComfortableHint")}
                                    </TableDisplayHint>
                                </span>
                            </DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value="compact">
                                <span className="flex w-full">
                                    {densityName("compact")}
                                    <TableDisplayHint>
                                        {t("ui.table.densityCompactHint")}
                                    </TableDisplayHint>
                                </span>
                            </DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
                {afterDensity}
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        {t("ui.table.columns")}
                        <TableDisplaySubValue>
                            {t("ui.table.hiddenCount", {count: hiddenCount})}
                        </TableDisplaySubValue>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="max-h-150 w-95 p-0">
                        {columns}
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        {t("ui.table.rowHeight")}
                        <TableDisplaySubValue>{heightName(rowHeight)}</TableDisplaySubValue>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-56">
                        <DropdownMenuRadioGroup
                            value={rowHeight}
                            onValueChange={(value) => onRowHeight(value as TableRowHeight)}
                        >
                            {(["short", "tall"] as const).map((height) => (
                                <DropdownMenuRadioItem key={height} value={height}>
                                    <span className="flex w-full">
                                        {heightName(height)}
                                        <TableDisplayHint>
                                            {t("ui.table.pixels", {
                                                size: TABLE_ROW_HEIGHT[height],
                                            })}
                                        </TableDisplayHint>
                                    </span>
                                </DropdownMenuRadioItem>
                            ))}
                        </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem onSelect={onResetWidths}>
                    {t("ui.table.resetWidths")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}
