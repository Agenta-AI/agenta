import {useRef, useState} from "react"

import {ScheduleBuilderPanel, useScheduleBuilder} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ChoiceSwitch} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {Button, cn, selectTriggerVariants} from "@agenta/ui/ui"
import {CalendarBlank, CaretDownIcon, Lightning} from "@phosphor-icons/react"

import {AutomationField} from "./AutomationField"
import {runsWhenLabel, type Automation, type AutomationKind} from "./automationModel"
import {AppIcon} from "./pickers/AppIcon"
import {EventPickerPanel, type EventSelection} from "./pickers/EventPickerPanel"
import {PickerOverlay} from "./pickers/PickerOverlay"
import {useConnectionApps} from "./pickers/useConnectionApps"

/**
 * When the automation runs, in one field: a schedule, or an event of a connected app. A new
 * automation switches between the two inside the field; a saved one keeps its kind.
 */
export const AutomationRunsWhenField = ({
    automation,
    onChangeCron,
    onChangeKind,
    onSelectEvent,
    onConnectApp,
    error,
}: {
    automation: Automation
    onChangeCron: (cron: string) => void
    /** Absent: the kind is fixed. */
    onChangeKind?: (kind: AutomationKind) => void
    onSelectEvent: (selection: EventSelection) => void
    /** Opens the catalog, for an app that is not connected yet. */
    onConnectApp: () => void
    error?: string
}) => {
    const t = useT(automationsEditorCatalog, automationsModelCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const [open, setOpen] = useState(false)
    const schedule = useScheduleBuilder(automation.cron ?? "", onChangeCron)
    const isSchedule = automation.kind === "schedule"
    const atOpen = useRef({cron: automation.cron, kind: automation.kind})
    const show = () => {
        atOpen.current = {cron: automation.cron, kind: automation.kind}
        schedule.refuse(null)
        setOpen(true)
    }
    // A schedule edit shows in the form at once; the sheet can take it back.
    const cancel = () => {
        const {cron, kind} = atOpen.current
        schedule.refuse(null)
        if (cron !== null && cron !== automation.cron) onChangeCron(cron)
        if (kind !== automation.kind) onChangeKind?.(kind)
        setOpen(false)
    }

    const unset = !isSchedule && !(automation.connectionId && automation.eventKey)
    const helper = isSchedule
        ? t("automations.editor.helperSchedule")
        : t("automations.editor.helperEvent")
    // The open panel shows its own refusal.
    const refusal = open ? null : schedule.refusal
    const scheduleError = !isSchedule
        ? undefined
        : schedule.validation.valid
          ? (refusal ?? undefined)
          : schedule.validation.error
    const fieldError = error ?? scheduleError

    return (
        <AutomationField
            label={t("automations.editor.runsWhen")}
            helper={helper}
            error={fieldError}
        >
            <PickerOverlay
                open={open}
                onOpenChange={(next) => {
                    if (next) show()
                    else if (phone) cancel()
                    else setOpen(false)
                }}
                phoneFooter={
                    <>
                        {isSchedule ? (
                            <Button onClick={() => setOpen(false)}>
                                {t("automations.editor.done")}
                            </Button>
                        ) : null}
                        <Button variant="ghost" onClick={cancel}>
                            {t("common.cancel")}
                        </Button>
                    </>
                }
                title={t("automations.editor.runsWhen")}
                trigger={
                    <button
                        type="button"
                        aria-invalid={fieldError ? true : undefined}
                        className={cn(
                            selectTriggerVariants({size: "compact"}),
                            "group/trigger in-data-[part-size=phone]:h-11",
                            // The border and the line under it say the error; the value stays readable.
                            "aria-[invalid=true]:text-foreground",
                            unset && "aria-[invalid=true]:text-muted-foreground",
                        )}
                    >
                        <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
                            {!isSchedule && automation.connectionId ? (
                                <BoundAppIcon connectionId={automation.connectionId} />
                            ) : null}
                            <span className="min-w-0 truncate">
                                {isSchedule
                                    ? schedule.summary
                                    : unset
                                      ? t("automations.editor.choosesWhen")
                                      : runsWhenLabel(automation)}
                            </span>
                        </span>
                        <CaretDownIcon
                            aria-hidden
                            className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trigger:rotate-180 motion-reduce:transition-none"
                        />
                    </button>
                }
            >
                <div className="flex min-h-0 flex-1 flex-col">
                    {onChangeKind ? (
                        <div className="shrink-0 p-3 pb-0">
                            <ChoiceSwitch<AutomationKind>
                                aria-label={t("automations.editor.runsWhen")}
                                value={automation.kind}
                                onChange={onChangeKind}
                                choices={[
                                    {
                                        value: "schedule",
                                        icon: <CalendarBlank aria-hidden />,
                                        label: phone
                                            ? t("automations.editor.kindScheduleShort")
                                            : t("automations.editor.kindSchedule"),
                                    },
                                    {
                                        value: "event",
                                        icon: <Lightning aria-hidden />,
                                        label: phone
                                            ? t("automations.editor.kindEventShort")
                                            : t("automations.editor.kindEvent"),
                                    },
                                ]}
                            />
                        </div>
                    ) : null}
                    {isSchedule ? (
                        <div className="min-h-0 overflow-y-auto p-3">
                            <ScheduleBuilderPanel
                                value={automation.cron ?? ""}
                                controls={schedule}
                            />
                        </div>
                    ) : (
                        <EventPickerPanel
                            automation={automation}
                            onConnectApp={() => {
                                setOpen(false)
                                onConnectApp()
                            }}
                            onDone={(selection) => {
                                setOpen(false)
                                onSelectEvent(selection)
                            }}
                        />
                    )}
                </div>
            </PickerOverlay>
        </AutomationField>
    )
}

/** Mounted only for an event: it reads the integrations catalog. */
const BoundAppIcon = ({connectionId}: {connectionId: string}) => {
    const app = useConnectionApps()(connectionId)
    return app ? <AppIcon logo={app.logo} label={app.label} /> : null
}
