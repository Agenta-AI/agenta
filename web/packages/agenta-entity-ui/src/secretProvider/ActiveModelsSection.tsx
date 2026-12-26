/** A connection's model list, with one field that searches it and adds IDs it lacks. */
import {useMemo, useState} from "react"

import type {ModelOption} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import providerKeyFormCatalog from "@agenta/i18n/catalogs/entityUi.providerKeyForm"
import {EmptyRow, GroupLabel, IconTile, ListGroup, ListRow, SearchInput} from "@agenta/ui/composed"
import {Cpu, Plus} from "@phosphor-icons/react"

import {ModelRows} from "./ModelRows"
import {relativeFetchTime} from "./providerCardText"
import {StatusLine} from "./StatusLine"

/** The one line under the list. */
export type ModelListStatus =
    | {kind: "none"}
    | {kind: "updating"}
    /** The fetch did not come back; the saved list stays. */
    | {kind: "unreachable"; note: string}
    | {kind: "fetched"; at: string}

export interface ActiveModelsSectionProps {
    options: ModelOption[]
    onToggle: (id: string, checked: boolean) => void
    onSelectAll: () => void
    onAddManual: (id: string) => void
    /** What the field says while there is no list: the API's models, or one endpoint's. */
    manualPlaceholder: string
    status: ModelListStatus
    /** "Update": fetch the list again without touching the key field. */
    onRefresh: () => void
    /** Set: the list shows what is active, and nothing can be checked or added. */
    lockedReason?: string
}

const ActiveModelsSection = ({
    options,
    onToggle,
    onSelectAll,
    onAddManual,
    manualPlaceholder,
    status,
    onRefresh,
    lockedReason,
}: ActiveModelsSectionProps) => {
    const t = useT(commonCatalog, providerConnectionCatalog, providerKeyFormCatalog)
    const [search, setSearch] = useState("")
    const term = search.trim()
    const label = t("entityUi.providerConnection.activeModels")

    const matching = useMemo(() => {
        const wanted = term.toLowerCase()
        if (!wanted) return options
        return options.filter(
            (option) =>
                option.id.toLowerCase().includes(wanted) ||
                option.name?.toLowerCase().includes(wanted),
        )
    }, [options, term])
    const canAdd =
        !lockedReason &&
        Boolean(term) &&
        !options.some((option) =>
            [option.id, option.name].some((known) => known?.toLowerCase() === term.toLowerCase()),
        )
    const addTerm = () => {
        if (!canAdd) return
        onAddManual(term)
        setSearch("")
    }
    const update = {label: t("entityUi.providerKeyForm.update"), onSelect: onRefresh}

    return (
        <section className="flex min-w-0 flex-col gap-1.5">
            <GroupLabel
                tone="field"
                action={
                    lockedReason || !options.length
                        ? undefined
                        : {
                              kind: "text",
                              label: t("entityUi.providerConnection.selectAll"),
                              onSelect: onSelectAll,
                          }
                }
            >
                {label}
            </GroupLabel>
            <div className="flex min-w-0 flex-col gap-4">
                {lockedReason ? null : (
                    <SearchInput
                        placeholder={
                            options.length
                                ? t("entityUi.providerConnection.searchModels", {
                                      count: options.length,
                                  })
                                : manualPlaceholder
                        }
                        allowClear
                        value={search}
                        onValueChange={setSearch}
                        onKeyDown={(event) => {
                            if (event.key !== "Enter") return
                            event.preventDefault()
                            addTerm()
                        }}
                    />
                )}
                <ListGroup aria-label={label} capped>
                    {canAdd ? (
                        <ListRow
                            mark={
                                <IconTile size={24}>
                                    <Plus aria-hidden />
                                </IconTile>
                            }
                            title={t("common.add")}
                            titleChip={
                                <span className="min-w-0 truncate font-mono text-code">{term}</span>
                            }
                            onPick={addTerm}
                            end={{
                                kind: "value",
                                text: t("entityUi.providerConnection.enterKey"),
                                wideOnly: true,
                            }}
                        />
                    ) : null}
                    {matching.length ? (
                        <ModelRows
                            options={matching}
                            onToggle={onToggle}
                            lockedReason={lockedReason}
                            resetKey={term}
                        />
                    ) : canAdd ? null : (
                        <EmptyRow icon={<Cpu aria-hidden />}>
                            {t("entityUi.providerConnection.noModelsYet")}
                        </EmptyRow>
                    )}
                </ListGroup>
                {status.kind === "updating" ? (
                    <StatusLine tone="progress">
                        {t("entityUi.providerKeyForm.updatingList")}
                    </StatusLine>
                ) : status.kind === "unreachable" ? (
                    <StatusLine tone="warning" action={update}>
                        {status.note}
                    </StatusLine>
                ) : status.kind === "fetched" ? (
                    <StatusLine tone="time" action={update}>
                        {t("entityUi.providerKeyForm.listUpdated", {
                            time: relativeFetchTime(status.at),
                        })}
                        {" ·"}
                    </StatusLine>
                ) : null}
            </div>
        </section>
    )
}

export default ActiveModelsSection
