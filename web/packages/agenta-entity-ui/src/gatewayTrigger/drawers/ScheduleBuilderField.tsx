import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from "react"

import {
    builderToCron,
    cronToBuilder,
    describeSchedule,
    formatNextRun,
    nextRunTime,
    summarizeSchedule,
    timesFormCleanGrid,
    validateSchedule,
    type CronCadence,
    type CronTimeOfDay,
    type ScheduleBuilderState,
} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import scheduleCatalog from "@agenta/i18n/catalogs/entityUi.scheduleBuilder"
import scheduleTextCatalog from "@agenta/i18n/catalogs/entityUi.scheduleText"
import {TimePicker} from "@agenta/ui/composed"
import {
    Button,
    cn,
    Field,
    Input,
    Popover,
    PopoverContent,
    PopoverTrigger,
    selectTriggerVariants,
} from "@agenta/ui/ui"
import {CalendarBlank, CaretDownIcon, Plus, X} from "@phosphor-icons/react"

import {scheduleTextNow} from "../scheduleText"

// ---------------------------------------------------------------------------
// ScheduleBuilderField — the collapsed "Schedule" row and the popover behind it.
//
// The cron string (the `value` prop) stays the source of truth: the builder edits a
// representable subset and the "Cron" preset is the raw editor for anything it can't draw.
// The row shows the schedule in words plus the next run; everything editable lives in the
// popover, so the form reads as five short fields rather than an open control panel.
// ---------------------------------------------------------------------------

const CADENCES = [
    {value: "hourly", label: "entityUi.scheduleBuilder.cadenceHourly"},
    {value: "daily", label: "entityUi.scheduleBuilder.cadenceDaily"},
    {value: "weekly", label: "entityUi.scheduleBuilder.cadenceWeekly"},
    {value: "monthly", label: "entityUi.scheduleBuilder.cadenceMonthly"},
    {value: "custom", label: "entityUi.scheduleBuilder.cadenceCron"},
] as const satisfies readonly {value: CronCadence; label: string}[]

// Mon-first display order; values follow the cron convention (0 = Sunday).
const WEEKDAYS = [
    {value: 1, label: "entityUi.scheduleBuilder.dayMon"},
    {value: 2, label: "entityUi.scheduleBuilder.dayTue"},
    {value: 3, label: "entityUi.scheduleBuilder.dayWed"},
    {value: 4, label: "entityUi.scheduleBuilder.dayThu"},
    {value: 5, label: "entityUi.scheduleBuilder.dayFri"},
    {value: 6, label: "entityUi.scheduleBuilder.daySat"},
    {value: 0, label: "entityUi.scheduleBuilder.daySun"},
] as const

// Common intervals as chips. An expression outside this set stays selected and joins the row
// (see `intervalOptions`), so a stored `*/5` is never silently rounded to a neighbouring chip.
const INTERVALS = [1, 2, 3, 4, 6, 8, 12]
const MINUTES = [0, 15, 30, 45]
const DAYS_OF_MONTH = Array.from({length: 31}, (_, i) => i + 1)

function fmtTime(t: CronTimeOfDay): string {
    return `${String(t.hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")}`
}

function parseTime(v: string): CronTimeOfDay | null {
    const m = /^(\d{2}):(\d{2})$/.exec(v)
    if (!m) return null
    const hour = Number(m[1])
    const minute = Number(m[2])
    // "99:99" matches the shape but is not a time; a bad cron field would reach the backend.
    if (hour > 23 || minute > 59) return null
    return {hour, minute}
}

/** Why a run time cannot join the others. */
type TimeRefusal = {kind: "duplicate"; time: string} | {kind: "conflict"; times: [string, string]}

/** Two times that differ in both fields are what one cron cannot combine. */
function refusalOf(others: CronTimeOfDay[], added: CronTimeOfDay): TimeRefusal | null {
    if (others.some((other) => sameTime(other, added)))
        return {kind: "duplicate", time: fmtTime(added)}
    if (timesFormCleanGrid([...others, added])) return null
    const other =
        others.find((time) => time.hour !== added.hour && time.minute !== added.minute) ?? others[0]
    const [first, second] = [fmtTime(other), fmtTime(added)].sort()
    return {kind: "conflict", times: [first, second]}
}

export interface ScheduleBuilderControls {
    builder: ScheduleBuilderState
    /** The collapsed row's words for the current expression — "Weekdays at 09:00 UTC". */
    summary: string
    /** "Next run …", or "" while the expression is invalid. */
    nextLine: string
    validation: ReturnType<typeof validateSchedule>
    /** Why the last run time was refused; the next accepted change clears it. */
    refusal: string | null
    refuse: (refusal: TimeRefusal | null) => void
    emit: (next: ScheduleBuilderState) => void
    setCronText: (text: string) => void
    selectCadence: (cadence: CronCadence) => void
}

/**
 * The builder state behind the field.
 *
 * Exported so a host with its own trigger and overlay (the mobile "Runs when" control, which
 * has to sit beside an event picker in one popover) drives {@link ScheduleBuilderPanel} from
 * the same state this field does, rather than reimplementing the cron round-trip.
 */
export function useScheduleBuilder(
    value: string,
    onChange: (cron: string) => void,
): ScheduleBuilderControls {
    const [builder, setBuilder] = useState<ScheduleBuilderState>(() => cronToBuilder(value).state)
    const [refused, setRefused] = useState<TimeRefusal | null>(null)
    const lastEmitted = useRef(value)

    // External cron change (edit-mode prefill, or a value set elsewhere) — re-derive
    // the builder. Skipped when we ourselves emitted it, so local state isn't clobbered.
    useEffect(() => {
        if (value === lastEmitted.current) return
        lastEmitted.current = value
        setBuilder(cronToBuilder(value).state)
        setRefused(null)
    }, [value])

    const emit = useCallback(
        (next: ScheduleBuilderState) => {
            setBuilder(next)
            setRefused(null)
            const cron = builderToCron(next)
            lastEmitted.current = cron
            onChange(cron)
        },
        [onChange],
    )

    // Raw cron typed in the Cron editor — stays in Cron (the user chose it); re-deriving
    // the cadence per keystroke would yank the editor out from under them.
    const setCronText = useCallback(
        (text: string) => {
            lastEmitted.current = text
            setBuilder((b) => ({...b, cadence: "custom", cron: text}))
            setRefused(null)
            onChange(text)
        },
        [onChange],
    )

    const selectCadence = useCallback(
        (cadence: CronCadence) => {
            if (cadence === builder.cadence) return
            if (cadence === "custom") {
                emit({...builder, cadence: "custom", cron: builderToCron(builder)})
                return
            }
            if (builder.cadence === "custom") {
                // Lossless when the raw expression already maps to that cadence; otherwise the
                // switch replaces it, which the Cron chip reverses by re-showing the generated one.
                const parsed = cronToBuilder(builder.cron)
                if (parsed.representable && parsed.state.cadence === cadence) {
                    emit(parsed.state)
                    return
                }
            }
            emit({...builder, cadence})
        },
        [builder, emit],
    )

    // Cadence, not just field shape: the backend refuses anything tighter than its
    // frequency floor, so catch it here instead of on submit.
    const validation = useMemo(() => validateSchedule(value), [value])
    // `textT` changes when the language or its catalog does; it only re-words these two lines.
    const textT = useT(scheduleTextCatalog)
    // A raw expression the builder cannot show ("*/15 * * * *") is described the way the
    // automation rows describe it ("Every 15 minutes"), so the field and the row agree.
    const summary = !validation.valid
        ? value
        : builder.cadence === "custom"
          ? describeSchedule(value, scheduleTextNow())
          : summarizeSchedule(builder, scheduleTextNow())
    const nextLine = useMemo(
        () => (validation.valid ? formatNextRun(value, scheduleTextNow()) : ""),
        [validation.valid, value, textT],
    )

    const t = useT(scheduleCatalog)
    const refusal = !refused
        ? null
        : refused.kind === "duplicate"
          ? t("entityUi.scheduleBuilder.timesDuplicate", {time: refused.time})
          : t("entityUi.scheduleBuilder.timesConflict", {
                first: refused.times[0],
                second: refused.times[1],
            })

    return {
        builder,
        summary,
        nextLine,
        validation,
        refusal,
        refuse: setRefused,
        emit,
        setCronText,
        selectCadence,
    }
}

/**
 * Everything editable about a schedule — the cadence chips, the cadence's own controls, and the
 * next-run footer. The panel only, with no trigger and no overlay of its own, so it can be
 * dropped into this field's popover or into a host's (see {@link useScheduleBuilder}).
 */
export function ScheduleBuilderPanel({
    value,
    controls,
}: {
    value: string
    controls: ScheduleBuilderControls
}) {
    const {builder, nextLine, validation, refusal, refuse, emit, setCronText, selectCadence} =
        controls
    const t = useT(scheduleCatalog)

    return (
        <div className="flex flex-col gap-3 in-data-[part-size=phone]:gap-4">
            <ChipRow aria-label={t("entityUi.scheduleBuilder.cadence")} fill>
                {CADENCES.map((c) => (
                    <PickerChip
                        key={c.value}
                        active={c.value === builder.cadence}
                        onClick={() => selectCadence(c.value)}
                    >
                        {t(c.label)}
                    </PickerChip>
                ))}
            </ChipRow>

            {builder.cadence === "weekly" && (
                <ChipRow aria-label={t("entityUi.scheduleBuilder.days")} fill>
                    {WEEKDAYS.map((d) => (
                        <PickerChip
                            key={d.value}
                            active={builder.weekdays.includes(d.value)}
                            onClick={() =>
                                emit({
                                    ...builder,
                                    weekdays: toggle(builder.weekdays, d.value),
                                })
                            }
                        >
                            {t(d.label)}
                        </PickerChip>
                    ))}
                </ChipRow>
            )}

            {builder.cadence === "monthly" && (
                <ChipRow aria-label={t("entityUi.scheduleBuilder.daysOfMonth")}>
                    {DAYS_OF_MONTH.map((d) => (
                        <PickerChip
                            key={d}
                            active={builder.daysOfMonth.includes(d)}
                            onClick={() =>
                                emit({...builder, daysOfMonth: toggle(builder.daysOfMonth, d)})
                            }
                        >
                            {d}
                        </PickerChip>
                    ))}
                </ChipRow>
            )}

            {builder.cadence === "hourly" && (
                <>
                    <ChipRow label={t("entityUi.scheduleBuilder.every")}>
                        {intervalOptions(builder.everyNHours).map((n) => (
                            <PickerChip
                                key={n}
                                active={n === builder.everyNHours}
                                onClick={() => emit({...builder, everyNHours: n})}
                            >
                                {t("entityUi.scheduleBuilder.hoursChip", {hours: n})}
                            </PickerChip>
                        ))}
                    </ChipRow>
                    <ChipRow label={t("entityUi.scheduleBuilder.atMinute")}>
                        {minuteOptions(builder.times[0]?.minute ?? 0).map((m) => (
                            <PickerChip
                                key={m}
                                active={m === (builder.times[0]?.minute ?? 0)}
                                onClick={() => emit({...builder, times: [{hour: 0, minute: m}]})}
                            >
                                :{String(m).padStart(2, "0")}
                            </PickerChip>
                        ))}
                    </ChipRow>
                </>
            )}

            {builder.cadence === "custom" && (
                <Field
                    label={t("entityUi.scheduleBuilder.expression")}
                    tooltip={t("entityUi.scheduleBuilder.cronHelp")}
                    error={validation.valid ? undefined : validation.error}
                    reserveError
                >
                    <Input
                        placeholder={t("entityUi.scheduleBuilder.cronPlaceholder")}
                        value={value}
                        onChange={(e) => setCronText(e.target.value)}
                        aria-label={t("entityUi.scheduleBuilder.cronAria")}
                        className="font-mono"
                    />
                </Field>
            )}

            {builder.cadence !== "custom" && builder.cadence !== "hourly" && (
                <TimesField
                    times={builder.times}
                    onChange={(times) => emit({...builder, times})}
                    onRefused={refuse}
                />
            )}

            {refusal ? (
                <span role="alert" className="text-meta text-destructive">
                    {refusal}
                </span>
            ) : nextLine ? (
                <span className="text-meta text-muted-foreground">{nextLine}</span>
            ) : null}
        </div>
    )
}

export function ScheduleBuilderField({
    value,
    onChange,
}: {
    value: string
    onChange: (cron: string) => void
}) {
    const controls = useScheduleBuilder(value, onChange)
    const {summary, nextLine, validation, refusal, refuse} = controls
    const [open, setOpen] = useState(false)

    return (
        <Field
            error={
                validation.valid ? (open ? undefined : (refusal ?? undefined)) : validation.error
            }
        >
            <div className="flex flex-col gap-1.5">
                <Popover
                    open={open}
                    onOpenChange={(next) => {
                        if (next) refuse(null)
                        setOpen(next)
                    }}
                >
                    <PopoverTrigger asChild>
                        {/* Styled as a Select trigger, not a Button: this reads as a field, and
                            must line up with the Name input and the Agent select beside it. The
                            height derives from padding + line-height, as Input's does. */}
                        <button
                            type="button"
                            className={cn(selectTriggerVariants(), "h-auto py-input-y")}
                        >
                            <span className="flex min-w-0 items-center gap-2">
                                <CalendarBlank
                                    size={14}
                                    className="shrink-0 text-muted-foreground"
                                />
                                <span className="min-w-0 truncate">{summary}</span>
                            </span>
                            {/* Same glyph SelectTrigger renders, so the two fields match. */}
                            <CaretDownIcon className="size-3 shrink-0 text-muted-foreground" />
                        </button>
                    </PopoverTrigger>
                    <PopoverContent
                        align="start"
                        className="w-[var(--radix-popover-trigger-width)] p-3"
                    >
                        <ScheduleBuilderPanel value={value} controls={controls} />
                    </PopoverContent>
                </Popover>

                {nextLine ? (
                    <span className="text-meta leading-snug text-muted-foreground">{nextLine}</span>
                ) : null}
            </div>
        </Field>
    )
}

// ---------------------------------------------------------------------------
// TimesField — one or more run times. The last one can't be removed, so the list is never
// empty (an empty list would emit `0 0 * * *` and silently reschedule to midnight). Cron's
// minute and hour fields are independent, so a time that would force cross-product runs is
// refused, and the line under the times says so.
// ---------------------------------------------------------------------------

function TimesField({
    times,
    onChange,
    onRefused,
}: {
    times: CronTimeOfDay[]
    onChange: (times: CronTimeOfDay[]) => void
    onRefused: (refusal: TimeRefusal) => void
}) {
    const t = useT(scheduleCatalog)

    const addTime = () => {
        const added = nextRunTime(times)
        const refusal = refusalOf(times, added)
        if (refusal) onRefused(refusal)
        else onChange([...times, added])
    }

    // In place, not sorted: the press that closes a picker can be on another time's button.
    const setTimeAt = (index: number, next: string) => {
        const time = parseTime(next)
        if (!time) return
        const refusal = refusalOf(
            times.filter((_, i) => i !== index),
            time,
        )
        if (refusal) onRefused(refusal)
        else onChange(times.map((each, i) => (i === index ? time : each)))
    }

    return (
        <div className="flex flex-col items-start gap-3 in-data-[part-size=phone]:gap-4">
            <ChipRow label={t("entityUi.scheduleBuilder.timeUtc")}>
                {/* Keyed by index: a value key would drop the focus on each accepted edit. */}
                {times.map((time, i) => (
                    <span
                        key={i}
                        className="flex items-center rounded-md bg-secondary in-data-[part-size=phone]:w-full in-data-[part-size=phone]:gap-1 in-data-[part-size=phone]:bg-transparent"
                    >
                        <TimePicker
                            step={300}
                            value={fmtTime(time)}
                            onChange={(next) => setTimeAt(i, next)}
                            aria-label={t("entityUi.scheduleBuilder.runTimeAria", {
                                time: fmtTime(time),
                            })}
                            className={cn(
                                // The clock comes first here.
                                "h-control-xs flex-row-reverse justify-end gap-1.5 rounded-md border-0 bg-transparent px-2 text-meta font-medium [&>svg]:size-3! [&>svg]:text-foreground",
                                "in-data-[part-size=phone]:h-[var(--phone-field)] in-data-[part-size=phone]:flex-1 in-data-[part-size=phone]:gap-2 in-data-[part-size=phone]:border in-data-[part-size=phone]:bg-background in-data-[part-size=phone]:px-2.5 in-data-[part-size=phone]:text-field-lg in-data-[part-size=phone]:font-normal in-data-[part-size=phone]:[&>svg]:size-4!",
                            )}
                        />
                        {times.length > 1 && (
                            <button
                                type="button"
                                aria-label={t("entityUi.scheduleBuilder.removeTime", {
                                    time: fmtTime(time),
                                })}
                                onClick={() => onChange(times.filter((_, j) => j !== i))}
                                className="focus-ring flex h-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent py-0 pl-0 pr-2 text-muted-foreground outline-none transition-colors hover:text-foreground in-data-[part-size=phone]:size-10 in-data-[part-size=phone]:p-0"
                            >
                                <X aria-hidden className="size-3" />
                            </button>
                        )}
                    </span>
                ))}
            </ChipRow>
            <Button
                variant="ghost"
                size="sm"
                onClick={addTime}
                className="-mb-0.5 -ml-1 gap-1.5 px-2"
            >
                <Plus aria-hidden className="size-3.5" />
                {t("entityUi.scheduleBuilder.add")}
            </Button>
        </div>
    )
}

// ---------------------------------------------------------------------------
// Bits
// ---------------------------------------------------------------------------

/** One choice of a chip row: 24px, or 32px in a phone's sheet. */
export function PickerChip({
    active,
    onClick,
    children,
}: {
    active: boolean
    onClick: () => void
    children: ReactNode
}) {
    return (
        <button
            type="button"
            data-slot="chip"
            aria-pressed={active}
            onClick={onClick}
            className={cn(
                "focus-ring flex h-control-xs shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border-0 px-2 py-0 font-[inherit] text-meta font-medium tabular-nums text-foreground outline-none transition-colors",
                "in-data-[part-size=phone]:h-9 in-data-[part-size=phone]:px-2.5 in-data-[part-size=phone]:text-btn-sm",
                active ? "bg-selected" : "bg-secondary hover:bg-accent",
            )}
        >
            {children}
        </button>
    )
}

type ChipRowProps = {
    /** On a phone the chips share the whole width. */
    fill?: boolean
    children: ReactNode
} & ({label: string; "aria-label"?: never} | {label?: never; "aria-label": string})

/** Chips that wrap, under a label or with a name for a screen reader. */
export function ChipRow({label, "aria-label": ariaLabel, fill, children}: ChipRowProps) {
    return (
        <div
            role="group"
            aria-label={ariaLabel ?? label}
            className={cn(
                "flex w-full flex-col in-data-[part-size=phone]:gap-1",
                label && "gap-2.5 pt-0.5 in-data-[part-size=phone]:pt-0",
            )}
        >
            {label ? (
                <span aria-hidden className="text-label font-medium leading-5 text-foreground">
                    {label}
                </span>
            ) : null}
            <div
                data-chip-fill={fill ? "" : undefined}
                className={cn(
                    "flex flex-wrap gap-1 in-data-[part-size=phone]:gap-1.5",
                    fill && "in-data-[part-size=phone]:[&>*]:grow",
                )}
            >
                {children}
            </div>
        </div>
    )
}

// The chip set, widened to include a stored value the presets don't cover (e.g. a 5-hour step).
function intervalOptions(current: number): number[] {
    return INTERVALS.includes(current) ? INTERVALS : [...INTERVALS, current].sort((a, b) => a - b)
}

function minuteOptions(current: number): number[] {
    return MINUTES.includes(current) ? MINUTES : [...MINUTES, current].sort((a, b) => a - b)
}

function sameTime(a: CronTimeOfDay, b: CronTimeOfDay): boolean {
    return a.hour === b.hour && a.minute === b.minute
}

function toggle(list: number[], value: number): number[] {
    if (list.includes(value)) {
        // Keep at least one selected.
        return list.length > 1 ? list.filter((v) => v !== value) : list
    }
    return [...list, value]
}

export default ScheduleBuilderField
