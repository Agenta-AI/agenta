import type {ComponentProps} from "react"

import {useT} from "@agenta/i18n"
import scenariosCatalog from "@agenta/i18n/catalogs/evaluations.scenarios"
import {
    TableDisplayHint,
    TableDisplayMenu,
    TableDisplaySubValue,
    type TableDensity,
    type TableRowHeight,
} from "@agenta/ui/table"
import {
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from "@agenta/ui/ui"

import {ScenarioColumnsPanel} from "./ScenarioColumnsPanel"
import type {ScenarioFieldColumn} from "./scenarioTableColumns"
import type {ScenarioView} from "./scenarioViewDefaults"

const NONE = "__none__"

/**
 * The Display menu of the Scenarios table: the shared table menu, with the label column after
 * density. Every change applies at once and is kept for the run.
 */
export const ScenariosDisplayMenu = ({
    view,
    labelOptions,
    labelKey,
    hiddenCount,
    columns,
    fieldLabel,
    onDensity,
    onLabel,
    onRowHeight,
    onResetWidths,
}: {
    view: ScenarioView
    /** The test case columns that can be the label column. */
    labelOptions: ScenarioFieldColumn[]
    labelKey: string | null
    hiddenCount: number
    columns: Omit<ComponentProps<typeof ScenarioColumnsPanel>, "labelName" | "fieldLabel">
    fieldLabel: (column: ScenarioFieldColumn) => string
    onDensity: (density: TableDensity) => void
    onLabel: (key: string | null) => void
    onRowHeight: (height: TableRowHeight) => void
    onResetWidths: () => void
}) => {
    const t = useT(scenariosCatalog)
    const label = labelOptions.find((column) => column.key === labelKey)
    const labelName = label ? fieldLabel(label) : null
    const shapeHint = (column: ScenarioFieldColumn) =>
        column.shape === "text-short"
            ? t("evaluations.scenarios.shortText")
            : column.shape === "text-long" || column.shape === "markdown"
              ? t("evaluations.scenarios.longText")
              : ""

    return (
        <TableDisplayMenu
            density={view.density}
            rowHeight={view.rowHeight}
            hiddenCount={hiddenCount}
            onDensity={onDensity}
            onRowHeight={onRowHeight}
            onResetWidths={onResetWidths}
            afterDensity={
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        {t("evaluations.scenarios.labelColumn")}
                        <TableDisplaySubValue>
                            {labelName ?? t("evaluations.scenarios.labelNone")}
                        </TableDisplaySubValue>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-70">
                        <DropdownMenuRadioGroup
                            value={labelKey ?? NONE}
                            onValueChange={(value) => onLabel(value === NONE ? null : value)}
                        >
                            <DropdownMenuRadioItem value={NONE}>
                                {t("evaluations.scenarios.labelNone")}
                            </DropdownMenuRadioItem>
                            {labelOptions.map((column) => (
                                <DropdownMenuRadioItem key={column.key} value={column.key}>
                                    <span className="flex w-full min-w-0">
                                        <span className="truncate">{fieldLabel(column)}</span>
                                        <TableDisplayHint>{shapeHint(column)}</TableDisplayHint>
                                    </span>
                                </DropdownMenuRadioItem>
                            ))}
                        </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            }
            columns={
                <ScenarioColumnsPanel {...columns} labelName={labelName} fieldLabel={fieldLabel} />
            }
        />
    )
}
