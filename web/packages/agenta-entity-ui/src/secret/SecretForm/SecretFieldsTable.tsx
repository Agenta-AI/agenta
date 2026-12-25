/** The fields of a JSON secret: one table, one row per field, no nesting. */
import {useT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {EmptyRow, ListGroup} from "@agenta/ui/composed"
import {PaneIconButton} from "@agenta/ui/pane"
import {
    Button,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"
import {BracketsCurly, Plus, Trash} from "@phosphor-icons/react"

import {
    coerceToType,
    primitiveTypeOf,
    PRIMITIVE_TYPES,
    textToValue,
    valueToText,
    type KvRow,
    type PrimitiveType,
} from "./primitives"
import type {SecretFormController} from "./useSecretForm"

const COLUMNS =
    "grid grid-cols-[1fr_1fr_6rem_2rem] in-data-[part-size=phone]:grid-cols-[1fr_1fr_5.5rem_2.75rem]"
const CELL = "min-w-0 border-0 border-l border-solid border-border-muted first:border-l-0"
// A cell is the field itself, so it has no box of its own; the focus and the error draw inside it.
const FIELD =
    "rounded-none border-0 bg-transparent focus-ring-inset aria-[invalid=true]:text-destructive aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--destructive)]"

const isPrimitiveType = (value: string): value is PrimitiveType =>
    PRIMITIVE_TYPES.some((type) => type === value)

/** The control of one value, by its type. */
const ValueCell = ({
    row,
    label,
    onChange,
}: {
    row: KvRow
    label: string
    onChange: (value: KvRow["value"]) => void
}) => {
    const t = useT(secretFormCatalog)
    const type = primitiveTypeOf(row.value)
    switch (type) {
        case "null":
            return (
                <span className="flex h-full items-center px-2.5 font-mono text-field-md text-muted-foreground">
                    null
                </span>
            )
        case "boolean":
            return (
                <Select
                    value={String(row.value)}
                    onValueChange={(next) => onChange(textToValue(next, "boolean"))}
                >
                    <SelectTrigger className={FIELD} aria-label={label}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="true">true</SelectItem>
                        <SelectItem value="false">false</SelectItem>
                    </SelectContent>
                </Select>
            )
        case "string":
        case "number":
            return (
                <Input
                    className={FIELD}
                    aria-label={label}
                    placeholder={t("entityUi.secretForm.valuePlaceholder")}
                    type={type === "number" ? "number" : "text"}
                    autoComplete="off"
                    spellCheck={false}
                    value={valueToText(row.value)}
                    onChange={(event) => onChange(textToValue(event.target.value, type))}
                />
            )
    }
}

export const SecretFieldsTable = ({
    controller: {kvRows, duplicateKeys, updateRow, addRow, removeRow},
}: {
    controller: SecretFormController
}) => {
    const t = useT(secretFormCatalog)
    const typeLabel: Record<PrimitiveType, string> = {
        string: t("entityUi.secretForm.formatText"),
        number: t("entityUi.secretForm.typeNumber"),
        boolean: t("entityUi.secretForm.typeBoolean"),
        null: t("entityUi.secretForm.typeNull"),
    }
    // Named by its key, so a reader hears the row and not only the column.
    const valueLabel = (row: KvRow, index: number) =>
        row.key.trim()
            ? t("entityUi.secretForm.rowValueFor", {key: row.key.trim()})
            : t("entityUi.secretForm.rowValueNumbered", {number: index + 1})

    return (
        <div className="flex flex-col items-start gap-3">
            {kvRows.length === 0 ? (
                <div className="w-full">
                    <ListGroup aria-label={t("entityUi.secretForm.fields")}>
                        <EmptyRow icon={<BracketsCurly />}>
                            {t("entityUi.secretForm.noFields")}
                        </EmptyRow>
                    </ListGroup>
                </div>
            ) : (
                <div className="flex w-full flex-col gap-1">
                    <span className="text-meta font-medium text-muted-foreground">
                        {t("entityUi.secretForm.fields")}
                    </span>
                    <div
                        role="group"
                        aria-label={t("entityUi.secretForm.fields")}
                        className="w-full overflow-hidden rounded-lg border border-solid border-border"
                    >
                        <div
                            aria-hidden
                            className={`${COLUMNS} min-h-7 text-meta text-muted-foreground`}
                        >
                            {[
                                t("entityUi.secretForm.columnKey"),
                                t("entityUi.secretForm.value"),
                                t("entityUi.secretForm.columnType"),
                            ].map((column) => (
                                <span key={column} className={`${CELL} flex items-center px-2.5`}>
                                    {column}
                                </span>
                            ))}
                        </div>
                        {kvRows.map((row, index) => (
                            <div
                                key={index}
                                className={`${COLUMNS} border-0 border-t border-solid border-border-muted`}
                            >
                                <div className={CELL}>
                                    <Input
                                        className={`${FIELD} font-mono`}
                                        autoFocus={!row.key && index === kvRows.length - 1}
                                        placeholder={t("entityUi.secretForm.keyPlaceholder")}
                                        aria-label={t("entityUi.secretForm.keyNumbered", {
                                            number: index + 1,
                                        })}
                                        aria-invalid={
                                            duplicateKeys.has(row.key.trim()) || undefined
                                        }
                                        autoComplete="off"
                                        spellCheck={false}
                                        value={row.key}
                                        onChange={(event) =>
                                            updateRow(index, {key: event.target.value})
                                        }
                                    />
                                </div>
                                <div className={CELL}>
                                    <ValueCell
                                        row={row}
                                        label={valueLabel(row, index)}
                                        onChange={(value) => updateRow(index, {value})}
                                    />
                                </div>
                                <div className={CELL}>
                                    <Select
                                        value={primitiveTypeOf(row.value)}
                                        onValueChange={(next) => {
                                            if (isPrimitiveType(next))
                                                updateRow(index, {
                                                    value: coerceToType(row.value, next),
                                                })
                                        }}
                                    >
                                        <SelectTrigger
                                            className={`${FIELD} text-muted-foreground`}
                                            aria-label={t("entityUi.secretForm.columnType")}
                                        >
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {PRIMITIVE_TYPES.map((type) => (
                                                <SelectItem key={type} value={type}>
                                                    {typeLabel[type]}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="flex items-center justify-center">
                                    <PaneIconButton
                                        label={t("entityUi.secretForm.removeField")}
                                        onClick={() => removeRow(index)}
                                    >
                                        <Trash />
                                    </PaneIconButton>
                                </div>
                            </div>
                        ))}
                    </div>
                    {duplicateKeys.size > 0 ? (
                        <span role="alert" className="text-meta text-destructive">
                            {t("entityUi.secretForm.duplicateKeys")}
                        </span>
                    ) : null}
                </div>
            )}
            <Button variant="outline" size="sm" onClick={addRow}>
                <Plus size={14} />
                {t("entityUi.secretForm.addField")}
            </Button>
        </div>
    )
}
