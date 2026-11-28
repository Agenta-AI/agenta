import {useState} from "react"

import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {FieldHelp, Segmented} from "@agenta/ui/ui"

import {ConfigJsonBlock} from "./ConfigJsonBlock"
import type {EvaluatorConfig} from "./useEvaluatorConfigs"

const MISSING = "—"
const FIELD_COLUMNS = "grid grid-cols-[minmax(0,180px)_minmax(0,120px)_minmax(0,1fr)] gap-x-2"

/** A setting as one line of text: a string as it is, anything else as compact JSON. */
const settingText = (value: unknown): string =>
    typeof value === "string" ? value : (JSON.stringify(value) ?? MISSING)

/** The fields an evaluator returns: one dense row per field, with its type and whether it is required. */
const FieldsTable = ({outputs}: {outputs: EvaluatorConfig["outputs"]}) => {
    const t = useT(runConfigurationCatalog)
    return (
        <div role="table" className="flex min-w-0 flex-col">
            <div
                role="row"
                className={`${FIELD_COLUMNS} h-row-dense items-center border-0 border-b border-solid border-border-muted text-meta text-muted-foreground`}
            >
                <span role="columnheader">{t("evaluations.runConfiguration.field")}</span>
                <span role="columnheader">{t("evaluations.runConfiguration.type")}</span>
                <span role="columnheader" className="inline-flex items-center gap-1">
                    {t("evaluations.runConfiguration.required")}
                    <FieldHelp label={t("evaluations.runConfiguration.required")} side="top">
                        {t("evaluations.runConfiguration.requiredHelp")}
                    </FieldHelp>
                </span>
            </div>
            {outputs.map((field) => (
                <div
                    key={field.name}
                    role="row"
                    className={`${FIELD_COLUMNS} h-row-dense items-center border-0 border-b border-solid border-border-muted`}
                >
                    <span role="cell" className="truncate font-mono text-code-sm text-foreground">
                        {field.name}
                    </span>
                    <span role="cell" className="truncate text-label text-muted-foreground">
                        {field.type ?? MISSING}
                    </span>
                    <span
                        role="cell"
                        className={
                            field.required
                                ? "text-label text-foreground"
                                : "text-label text-muted-foreground"
                        }
                    >
                        {field.required
                            ? t("evaluations.runConfiguration.yes")
                            : t("evaluations.runConfiguration.no")}
                    </span>
                </div>
            ))}
        </div>
    )
}

/**
 * What an open evaluator row shows: the description, the type and the settings when the revision
 * has them, then the returned fields or the stored JSON.
 */
export const EvaluatorConfigDetail = ({evaluator}: {evaluator: EvaluatorConfig}) => {
    const t = useT(runConfigurationCatalog)
    const {description, typeLabel, settings, outputs, snapshot} = evaluator
    const [view, setView] = useState<"fields" | "json">(outputs.length > 0 ? "fields" : "json")
    const settingEntries = Object.entries(settings ?? {})

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {description ? (
                <p className="m-0 break-words text-body-sm text-muted-foreground">{description}</p>
            ) : null}
            {typeLabel || settingEntries.length > 0 ? (
                <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-2 gap-y-1 text-body-sm">
                    {typeLabel ? (
                        <>
                            <dt className="text-muted-foreground">
                                {t("evaluations.runConfiguration.type")}
                            </dt>
                            <dd className="m-0 min-w-0 break-words text-foreground">{typeLabel}</dd>
                        </>
                    ) : null}
                    {settingEntries.length > 0 ? (
                        <>
                            <dt className="text-muted-foreground">
                                {t("evaluations.runConfiguration.settings")}
                            </dt>
                            <dd className="m-0 flex min-w-0 flex-col gap-1">
                                {settingEntries.map(([key, value]) => (
                                    <span key={key} className="flex min-w-0 flex-wrap gap-x-2">
                                        <span className="font-mono text-code-sm text-muted-foreground">
                                            {key}
                                        </span>
                                        <span className="min-w-0 whitespace-pre-wrap break-words text-code text-foreground">
                                            {settingText(value)}
                                        </span>
                                    </span>
                                ))}
                            </dd>
                        </>
                    ) : null}
                </dl>
            ) : null}
            {outputs.length > 0 ? (
                <Segmented
                    size="sm"
                    // The open row sits on the muted tone, so the track takes the next tone up.
                    className="self-start bg-secondary"
                    aria-label={t("evaluations.runConfiguration.showAs")}
                    value={view}
                    onChange={(next) => setView(next === "json" ? "json" : "fields")}
                    options={[
                        {value: "fields", label: t("evaluations.runConfiguration.fields")},
                        {value: "json", label: t("evaluations.runConfiguration.json")},
                    ]}
                />
            ) : null}
            {view === "fields" ? (
                <FieldsTable outputs={outputs} />
            ) : (
                <ConfigJsonBlock value={snapshot} />
            )}
        </div>
    )
}
