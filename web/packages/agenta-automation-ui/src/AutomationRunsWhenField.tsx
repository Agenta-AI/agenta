import {useRef, useState} from "react"

import {
    ChipRow,
    PickerChip,
    ScheduleBuilderPanel,
    useScheduleBuilder,
} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ChoiceSwitch} from "@agenta/ui/composed"
import {CaretDownIcon} from "@agenta/ui/icons"
import {useIsPanePhone} from "@agenta/ui/pane"
import {LIFT} from "@agenta/ui/styles"
import {Button, cn, selectTriggerVariants} from "@agenta/ui/ui"
import {CalendarBlank, Lightning} from "@phosphor-icons/react"

import {AutomationField} from "./AutomationField"
import {runsWhenLabel, type Automation, type AutomationKind} from "./automationModel"
import {AppIcon} from "./pickers/AppIcon"
import {EventPickerPanel, type EventSelection} from "./pickers/EventPickerPanel"
import {PickerOverlay} from "./pickers/PickerOverlay"
import {useConnectionApps} from "./pickers/useConnectionApps"

const KINDS = [
    {
        kind: "schedule",
        Icon: CalendarBlank,
        label: "automations.editor.kindSchedule",
        shortLabel: "automations.editor.kindScheduleShort",
    },
    {
        kind: "event",
        Icon: Lightning,
        label: "automations.editor.kindEvent",
        shortLabel: "automations.editor.kindEventShort",
    },
] as const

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

    const kindChoice = !onChangeKind ? null : phone ? (
        <ChipRow aria-label={t("automations.editor.runsWhen")} fill>
            {KINDS.map(({kind, Icon, shortLabel}) => (
                <PickerChip
                    key={kind}
                    active={automation.kind === kind}
                    onClick={() => onChangeKind(kind)}
                >
                    <Icon aria-hidden className="size-3" />
                    {t(shortLabel)}
                </PickerChip>
            ))}
        </ChipRow>
    ) : (
        <ChoiceSwitch<AutomationKind>
            aria-label={t("automations.editor.runsWhen")}
            value={automation.kind}
            onChange={onChangeKind}
            choices={KINDS.map(({kind, label}) => ({value: kind, label: t(label)}))}
        />
    )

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
                            "group/trigger in-data-[part-size=phone]:h-[var(--phone-field)]",
                            // The border and the line under it say the error; the value stays readable.
                            "aria-[invalid=true]:text-foreground",
                            unset && "aria-[invalid=true]:text-muted-foreground",
                        )}
                    >
                        <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
                            {!isSchedule && automation.connectionId ? (
                                <BoundAppIcon connectionId={automation.connectionId} />
                            ) : null}
                            <span
                                className={cn(
                                    "min-w-0 truncate",
                                    // What was typed, not words.
                                    isSchedule && !schedule.validation.valid
                                        ? "font-mono"
                                        : LIFT.label,
                                )}
                            >
                                {isSchedule
                                    ? schedule.summary
                                    : unset
                                      ? t("automations.editor.choosesWhen")
                                      : runsWhenLabel(automation)}
                            </span>
                        </span>
                        <CaretDownIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trigger:rotate-180 motion-reduce:transition-none"
                        />
                    </button>
                }
            >
                {isSchedule ? (
                    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3 in-data-[part-size=phone]:gap-4">
                        {kindChoice}
                        <ScheduleBuilderPanel value={automation.cron ?? ""} controls={schedule} />
                    </div>
                ) : (
                    <EventPickerPanel
                        automation={automation}
                        kindChoice={kindChoice}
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
            </PickerOverlay>
        </AutomationField>
    )
}

/** Mounted only for an event: it reads the integrations catalog. */
const BoundAppIcon = ({connectionId}: {connectionId: string}) => {
    const app = useConnectionApps()(connectionId)
    return app ? <AppIcon size={20} logo={app.logo} label={app.label} /> : null
}
