import {useMemo, useState} from "react"

import {useTriggerConnectionsQuery, type TriggerSubscription} from "@agenta/entities/gatewayTrigger"
import {PickerChip} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {
    EmptyBlock,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorRow,
    SearchInput,
} from "@agenta/ui/composed"
import {SkeletonBlock} from "@agenta/ui/ui"
import {MagnifyingGlass, Plugs, Plus} from "@phosphor-icons/react"

import type {Automation} from "../automationModel"

import {AppIcon} from "./AppIcon"
import type {EventConfig} from "./eventConfig"
import {EventFilters} from "./EventFilters"
import {EventList} from "./EventList"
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
    onConnectApp,
    onDone,
}: {
    automation: Automation
    onConnectApp: () => void
    onDone: (selection: EventSelection) => void
}) => {
    const t = useT(automationsEditorCatalog)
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
    return (
        <>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3">
                {load.kind === "loading" ? (
                    <div role="status" aria-busy aria-label={t("automations.editor.loading")}>
                        <div className="flex gap-1.5">
                            <SkeletonBlock className="h-control-sm w-24" />
                            <SkeletonBlock className="h-control-sm w-20" />
                            <SkeletonBlock className="h-control-sm w-22" />
                        </div>
                        <SkeletonBlock className="my-3 h-control" />
                        {[0, 1, 2, 3].map((index) => (
                            <ListRowSkeleton key={index} mark={false} index={index} />
                        ))}
                    </div>
                ) : load.kind === "error" ? (
                    <ListGroup aria-label={t("automations.editor.apps")}>
                        <LoadErrorRow
                            text={t("automations.editor.loadAppsFailed")}
                            onRetry={load.onRetry}
                            retrying={load.retrying}
                        />
                    </ListGroup>
                ) : app ? (
                    <>
                        <div
                            role="group"
                            aria-label={t("automations.editor.apps")}
                            className="flex max-h-24 shrink-0 flex-wrap gap-1.5 overflow-y-auto"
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
                        <SearchInput
                            value={search}
                            onValueChange={setSearch}
                            placeholder={t("automations.editor.searchAppEvents", {app: app.label})}
                            aria-label={t("automations.editor.searchAppEvents", {app: app.label})}
                        />
                        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto">
                            <EventList
                                integrationKey={app.integrationKey}
                                appLabel={app.label}
                                place={{kind: "picker"}}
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
                        </div>
                    </>
                ) : (
                    <EmptyBlock
                        icon={<Plugs />}
                        title={t("automations.editor.noAppsConnected")}
                        description={t("automations.editor.noAppsConnectedBody")}
                    />
                )}
            </div>
            <div className="shrink-0 border-0 border-t border-solid border-border-muted p-1">
                <ListGroup variant="flat" aria-label={t("automations.editor.connectApp")}>
                    {search.trim() ? (
                        <ListRow
                            mark={<MagnifyingGlass aria-hidden className="mx-1" />}
                            title={t("automations.editor.clearSearch")}
                            onPick={() => setSearch("")}
                        />
                    ) : null}
                    <ListRow
                        mark={<Plus aria-hidden className="mx-1" />}
                        title={
                            app
                                ? t("automations.editor.connectAnotherApp")
                                : t("automations.editor.connectApp")
                        }
                        onPick={onConnectApp}
                    />
                </ListGroup>
            </div>
        </>
    )
}

const NO_CONFIG: EventConfig = {}
