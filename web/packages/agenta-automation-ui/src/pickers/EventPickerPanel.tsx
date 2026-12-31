import {useMemo, useState, type ReactNode} from "react"

import {useTriggerConnectionsQuery, type TriggerSubscription} from "@agenta/entities/gatewayTrigger"
import {PickerChip} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ListRowSkeleton, SearchInput} from "@agenta/ui/composed"
import {ArrowClockwiseIcon as ArrowClockwise} from "@agenta/ui/icons"
import {cn, SkeletonBlock} from "@agenta/ui/ui"
import {Plus, X} from "@phosphor-icons/react"

import type {Automation} from "../automationModel"

import {AppIcon} from "./AppIcon"
import type {EventConfig} from "./eventConfig"
import {EventFilters} from "./EventFilters"
import {EventList, PICKER_ROWS} from "./EventList"
import {PickerAction, PickerActions} from "./PickerActions"
import {PickerNote} from "./PickerNote"
import {useConnectedApps} from "./useConnectedApps"
import {useConnectionApps} from "./useConnectionApps"
import {useEventSearch} from "./useEventSearch"

/** A picked event and its filters. */
export interface EventSelection {
    connectionId: string
    eventKey: string
    triggerConfig: EventConfig | undefined
}

type Step = {step: "browse"} | {step: "filters"; connectionId: string; eventKey: string}

/**
 * Which event runs an automation: the connected apps, the events of one, then the event's filters.
 * It opens on the event the automation has. The choice leaves on "Done", never on the pick.
 */
export const EventPickerPanel = ({
    automation,
    kindChoice,
    onConnectApp,
    onDone,
}: {
    automation: Automation
    /** Schedule or event, over the apps. */
    kindChoice: ReactNode
    onConnectApp: () => void
    onDone: (selection: EventSelection) => void
}) => {
    const t = useT(automationsEditorCatalog, commonCatalog)
    const load = useConnectedApps()
    const {connections} = useTriggerConnectionsQuery()
    const appOf = useConnectionApps()
    const {connectionId, eventKey} = automation
    const [step, setStep] = useState<Step>(
        connectionId && eventKey ? {step: "filters", connectionId, eventKey} : {step: "browse"},
    )
    // Null: the bound app, else the first one.
    const [pickedApp, setPickedApp] = useState<string | null>(null)
    const [search, setSearch] = useEventSearch()
    const boundApp = connections.find(({id}) => id === connectionId)?.integration_key

    const stored = useMemo<EventConfig>(
        () => (automation.raw as TriggerSubscription).data?.trigger_config ?? {},
        [automation.raw],
    )

    if (step.step === "filters") {
        const app = appOf(step.connectionId)
        return (
            <EventFilters
                key={step.eventKey}
                integrationKey={app?.integrationKey ?? ""}
                appLabel={app?.label ?? null}
                eventKey={step.eventKey}
                stored={step.eventKey === eventKey ? stored : NO_CONFIG}
                onBack={() => setStep({step: "browse"})}
                onDone={(triggerConfig) =>
                    onDone({
                        connectionId: step.connectionId,
                        eventKey: step.eventKey,
                        triggerConfig,
                    })
                }
            />
        )
    }

    const apps = load.kind === "ready" ? load.apps : []
    const app =
        apps.find(({integrationKey}) => integrationKey === (pickedApp ?? boundApp)) ?? apps[0]
    const searchApp = app && t("automations.editor.searchAppEvents", {app: app.label})
    return (
        <>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3">
                {kindChoice}
                {load.kind === "loading" ? (
                    <div
                        role="status"
                        aria-busy
                        aria-label={t("automations.editor.loading")}
                        className="flex flex-col gap-3"
                    >
                        <div className="flex gap-1">
                            {["w-21", "w-16", "w-18", "w-19"].map((width) => (
                                <SkeletonBlock key={width} className={cn("h-control-xs", width)} />
                            ))}
                        </div>
                        <SkeletonBlock className="h-control part-small:h-(--part-field)" />
                        <div className={PICKER_ROWS}>
                            {[0, 1, 2, 3, 4].map((index) => (
                                <ListRowSkeleton key={index} mark={false} index={index} />
                            ))}
                        </div>
                    </div>
                ) : load.kind === "error" ? (
                    <PickerNote title={t("automations.editor.loadAppsFailed")} />
                ) : app ? (
                    <>
                        <div
                            role="group"
                            aria-label={t("automations.editor.apps")}
                            className="flex max-h-24 shrink-0 flex-wrap gap-1 overflow-y-auto part-small:gap-1.5"
                        >
                            {apps.map((candidate) => (
                                <PickerChip
                                    key={candidate.integrationKey}
                                    active={candidate === app}
                                    onClick={() => {
                                        setPickedApp(candidate.integrationKey)
                                        // The words were typed for the other app.
                                        setSearch("")
                                    }}
                                >
                                    <AppIcon logo={candidate.logo} label={candidate.label} />
                                    {candidate.label}
                                </PickerChip>
                            ))}
                        </div>
                        <EventList
                            integrationKey={app.integrationKey}
                            appLabel={app.label}
                            place={{
                                kind: "picker",
                                searchField: (
                                    <SearchInput
                                        value={search}
                                        onValueChange={setSearch}
                                        placeholder={searchApp}
                                        aria-label={searchApp}
                                    />
                                ),
                            }}
                            search={search}
                            selectedKey={
                                app.integrationKey === boundApp
                                    ? (eventKey ?? undefined)
                                    : undefined
                            }
                            onPick={({key}) =>
                                setStep({
                                    step: "filters",
                                    connectionId: app.connectionId,
                                    eventKey: key,
                                })
                            }
                        />
                    </>
                ) : (
                    <PickerNote title={t("automations.editor.noAppsConnected")}>
                        {t("automations.editor.noAppsConnectedBody")}
                    </PickerNote>
                )}
            </div>
            {load.kind === "loading" ? null : (
                <PickerActions>
                    {load.kind === "error" ? (
                        <PickerAction
                            icon={<ArrowClockwise aria-hidden />}
                            label={t("common.retry")}
                            busy={load.retrying}
                            onSelect={load.onRetry}
                        />
                    ) : (
                        <>
                            {search.trim() ? (
                                <PickerAction
                                    icon={<X aria-hidden />}
                                    label={t("automations.editor.clearSearch")}
                                    onSelect={() => setSearch("")}
                                />
                            ) : null}
                            <PickerAction
                                icon={<Plus aria-hidden />}
                                label={
                                    app
                                        ? t("automations.editor.connectAnotherApp")
                                        : t("automations.editor.connectApp")
                                }
                                onSelect={onConnectApp}
                            />
                        </>
                    )}
                </PickerActions>
            )}
        </>
    )
}

const NO_CONFIG: EventConfig = {}
