import {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react"

import {Editor} from "@agenta/editor/editor"
import {cronToBuilder, summarizeSchedule} from "@agenta/entities/gatewayTrigger"
import {createT, useT} from "@agenta/i18n"
import schemaFormCatalog from "@agenta/i18n/catalogs/entityUi.schemaForm"
import {buildFormFieldsFromSchema, type FormFieldDescriptor} from "@agenta/shared/utils"
import {AutosizeTextarea, InputNumber, TimePicker} from "@agenta/ui/composed"
import {
    Accordion,
    AccordionContent,
    AccordionItem,
    AccordionTrigger,
    Button,
    Input,
} from "@agenta/ui/ui"
import {
    CaretLeft,
    CaretRight,
    Check,
    Minus,
    MinusCircle,
    Plus,
    SlidersHorizontal,
} from "@phosphor-icons/react"
// DELIBERATE RESIDUE — rc-form stays as the state engine (registration, rules,
// validateFields, useWatch). The `form: FormInstance` prop is cross-package public API:
// hosts create it via gatewayTrigger's `useSchemaFormInstance` (automation-ui's
// EventPickerPanel). Removing the engine here would break those hosts; it needs its own
// coordinated chunk that owns them.
import Form, {List, useForm, useWatch} from "@rc-component/form"
import type {FormInstance} from "@rc-component/form"

import {HelpTip} from "../../drawers/shared/HelpTip"
import {ScheduleBuilderField} from "../../gatewayTrigger/drawers/ScheduleBuilderField"
import {scheduleTextNow} from "../../gatewayTrigger/scheduleText"

import {FormItem} from "./FormItem"
import {
    ChipsInput,
    Chip,
    DateTimeInput,
    FormSwitch,
    MultiSelect,
    SelectControl,
} from "./schemaFormControls"
import {
    DEFAULT_CRON,
    OTHER_ENUM_OPTION,
    commitCustomValue,
    cronInitialValue,
    enumOptionsOf,
    isOffOptionsValue,
    partitionCustomValues,
    resolveDigitSelection,
    selectOptionsWithOther,
    splitOtherFromSelection,
    toggleCardSelection,
    typeCustomValue,
    wantsChoiceCards,
    type EnumOption,
} from "./schemaFormOptions"

export interface StepInfo {
    /** Current field index; equals `total` on the review step. */
    step: number
    total: number
    isReview: boolean
    /** True only when stepper mode is actually active (`stepper` && >1 field). */
    isStepper: boolean
    /** A previous step exists (⌘← applies). */
    canGoBack: boolean
    /** A forward step exists — another question or the review (⌘→ applies). */
    canGoNext: boolean
    /** The current question renders choice cards, so 1–9 digit selection applies. */
    pickable: boolean
}

export interface SchemaFormHandle {
    getValues: () => Promise<Record<string, unknown>>
    /** Stepper mode: jump to the step holding this field (e.g. after a validation failure). */
    goToField?: (name: string | (string | number)[]) => void
    /** Stepper mode: advance one step (into review at the end); no-op otherwise. */
    next?: () => void
    /** Stepper mode: go back one step; no-op otherwise. */
    prev?: () => void
}

interface Props {
    schema: Record<string, unknown> | null | undefined
    /** Optional external form instance (cross-package hosts pass one; internal use omits it). */
    form?: FormInstance
    disabled?: boolean
    jsonMode?: boolean
    /**
     * What the optional-fields collapse calls itself, given the count. Defaults to
     * A host whose optional fields are something more specific than "fields" (event filters) passes
     * its own words, and gets an "add" button in place of the "Optional (N)" heading.
     */
    optionalLabel?: (count: number) => string
    /** Render optional fields inline instead of behind an "Optional (N)" collapse. */
    flat?: boolean
    /** Opt-in `format` handling (date/date-time/multiline/email/uri) — see BuildFormFieldsOptions. */
    formats?: boolean
    /** Opt-in: render enum fields with an "Other…" custom-value escape hatch (elicitation forms). */
    openEnums?: boolean
    /** Fires with ALL current values on any field change (e.g. draft persistence). */
    onValuesChange?: (values: Record<string, unknown>) => void
    /** One question at a time + a final review step (elicitation "x-ag-stepper" hint). */
    stepper?: boolean
    /** Reports the current stepper position so a host footer can show Next vs Accept. */
    onStepChange?: (info: StepInfo) => void
}

const SchemaForm = forwardRef<SchemaFormHandle, Props>(
    (
        {
            schema,
            form: formProp,
            disabled,
            jsonMode,
            flat,
            optionalLabel,
            formats,
            openEnums,
            onValuesChange,
            stepper,
            onStepChange,
        },
        ref,
    ) => {
        const t = useT(schemaFormCatalog)
        const [form] = useForm(formProp)
        const fields = useMemo(
            () =>
                buildFormFieldsFromSchema(schema, "", {
                    formats: !!formats,
                    openEnums: !!openEnums,
                }),
            [schema, formats, openEnums],
        )
        const requiredFields = useMemo(() => fields.filter((f) => f.required), [fields])
        // Stepper: fields stay MOUNTED and are CSS-hidden per step (unmounting would drop antd
        // registration — defaults and typed values would vanish from an untouched submit).
        const [step, setStep] = useState(0)
        const stepperOn = !!stepper && fields.length > 1
        const onReview = stepperOn && step >= fields.length
        const stepRefs = useRef<(HTMLDivElement | null)[]>([])
        const reviewRef = useRef<HTMLDivElement | null>(null)
        const prevStepRef = useRef(-1)
        // When the stepper becomes active or changes step, focus the answer surface so the
        // shortcuts advertised by its host work immediately without an extra click or Tab.
        useEffect(() => {
            if (!stepperOn || prevStepRef.current === step) return
            prevStepRef.current = step
            requestAnimationFrame(() => {
                const root = onReview ? reviewRef.current : stepRefs.current[step]
                root?.querySelector<HTMLElement>(
                    '[tabindex="0"], input:not([type="hidden"]), textarea',
                )?.focus()
            })
        }, [step, stepperOn, onReview])
        useEffect(() => {
            const current = onReview ? undefined : fields[step]
            onStepChange?.({
                step,
                total: fields.length,
                isReview: onReview,
                isStepper: stepperOn,
                canGoBack: stepperOn && step > 0,
                canGoNext: stepperOn && !onReview,
                pickable: stepperOn && !!current && wantsChoiceCards(current),
            })
        }, [step, fields, onReview, stepperOn, onStepChange])
        useWatch([], form) // review rows re-render as answers change
        const optionalFields = useMemo(() => fields.filter((f) => !f.required), [fields])

        // JSON editor state
        const jsonRef = useRef("")
        const [jsonError, setJsonError] = useState<string | null>(null)

        // Sync form → JSON when entering JSON mode
        const lastFormSnapshot = useRef<string>("{}")
        const syncFormToJson = useCallback(() => {
            try {
                const values = form.getFieldsValue(true)
                const cleaned = cleanFormValues(values)
                const json = JSON.stringify(cleaned, null, 2)
                lastFormSnapshot.current = json
                jsonRef.current = json
                setJsonError(null)
            } catch {
                lastFormSnapshot.current = "{}"
                jsonRef.current = "{}"
            }
        }, [form])

        // When jsonMode turns on, snapshot form values
        const prevJsonMode = useRef(jsonMode)
        if (jsonMode && !prevJsonMode.current) {
            syncFormToJson()
        }
        prevJsonMode.current = jsonMode

        const handleJsonChange = useCallback(({textContent}: {textContent: string}) => {
            jsonRef.current = textContent
            try {
                JSON.parse(textContent)
                setJsonError(null)
            } catch (e) {
                setJsonError(
                    e instanceof Error ? e.message : tNow("entityUi.schemaForm.invalidJson"),
                )
            }
        }, [])

        useImperativeHandle(
            ref,
            () => ({
                getValues: async () => {
                    if (jsonMode) {
                        const text = jsonRef.current
                        const parsed = JSON.parse(text)
                        if (typeof parsed !== "object" || parsed === null) {
                            throw new Error("Input must be a JSON object")
                        }
                        return parsed as Record<string, unknown>
                    } else {
                        const values = await form.validateFields()
                        return cleanFormValues(values)
                    }
                },
                goToField: (name) => {
                    const flatName = Array.isArray(name) ? name.join(".") : name
                    const i = fields.findIndex((f) => f.name === flatName)
                    if (i >= 0) setStep(i)
                },
                next: () => setStep((s) => (stepperOn ? Math.min(s + 1, fields.length) : s)),
                prev: () => setStep((s) => Math.max(0, s - 1)),
            }),
            [jsonMode, form, fields, stepperOn],
        )

        if (fields.length === 0 && !jsonMode) {
            return (
                <span className="text-meta text-muted-foreground">
                    {t("entityUi.schemaForm.noInputParameters")}
                </span>
            )
        }

        if (jsonMode) {
            return (
                <div className="flex flex-col gap-1">
                    <div className="rounded-lg border border-solid border-border overflow-hidden">
                        <Editor
                            initialValue={lastFormSnapshot.current}
                            onChange={handleJsonChange}
                            codeOnly
                            showToolbar={false}
                            language="json"
                            validationSchema={schema ?? undefined}
                            dimensions={{width: "100%", height: 280}}
                            disabled={disabled}
                        />
                    </div>
                    {jsonError && <span className="text-meta text-destructive">{jsonError}</span>}
                </div>
            )
        }

        return (
            <Form
                form={form}
                // Raw values on purpose: cleanFormValues would recurse into (and destroy) dayjs
                // objects and JSON.parse typed strings — wrong for a draft snapshot.
                onValuesChange={onValuesChange ? (_, all) => onValuesChange(all) : undefined}
                component={false}
            >
                {/* No Enter-advance in the stepper: in chat, Enter means "send" (the composer
                    says ↵ Send) — overloading it to page a form is a conflicting affordance. */}
                {stepperOn ? (
                    <div
                        className="flex flex-col gap-2"
                        onKeyDown={(e) => {
                            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
                            // ⌘/Ctrl+←/→ pages deterministically from ANY focus context —
                            // inputs included. Plain arrows page only where nothing owns them
                            // (a caret or dropdown keeps its native arrow behavior).
                            const paging = e.metaKey || e.ctrlKey
                            if (!paging) {
                                const t = e.target as HTMLElement
                                if (
                                    t.tagName === "INPUT" ||
                                    t.tagName === "TEXTAREA" ||
                                    t.closest(
                                        "[data-slot=select-trigger], [data-slot=multi-select-trigger], [data-slot=chips-input]",
                                    )
                                )
                                    return
                            }
                            e.preventDefault()
                            e.stopPropagation()
                            if (e.key === "ArrowLeft" && step > 0) setStep(step - 1)
                            if (e.key === "ArrowRight" && !onReview) setStep(step + 1)
                        }}
                    >
                        {/* Segmented progress: multi-step-ness at a glance. */}
                        <div className="flex gap-1" aria-hidden>
                            {fields.map((f, i) => (
                                <span
                                    key={f.name}
                                    className={`h-0.5 flex-1 rounded-sm ${
                                        i < (onReview ? fields.length : step + 1)
                                            ? "bg-primary"
                                            : "bg-secondary"
                                    }`}
                                />
                            ))}
                        </div>
                        <div className="flex items-start justify-between gap-3">
                            {/* Stepper promotes the active question to a header — field labels
                                are hidden below (hideLabel), this IS the question. */}
                            {onReview ? (
                                <span className="text-label font-semibold">
                                    {t("entityUi.schemaForm.reviewAnswers")}
                                </span>
                            ) : (
                                <div className="flex min-w-0 flex-col">
                                    <span className="text-label font-semibold">
                                        <span className="text-primary">{`${step + 1}. `}</span>
                                        {fields[step].label}
                                        {fields[step].required && (
                                            <span className="text-destructive ml-1">*</span>
                                        )}
                                    </span>
                                    {fields[step].description && (
                                        <span className="text-meta leading-snug text-muted-foreground">
                                            {fields[step].description}
                                        </span>
                                    )}
                                </div>
                            )}
                            <div className="flex shrink-0 items-center gap-0.5">
                                {!onReview && !fields[step].required && (
                                    <Button
                                        variant="ghost"
                                        className="h-6 px-1.5 text-meta opacity-60"
                                        onClick={() => {
                                            // Skip = no answer: clear the field (incl. a schema
                                            // default the user didn't endorse). setFieldValue
                                            // fires no onValuesChange — sync the draft or a
                                            // reload resurrects the skipped answer.
                                            form.setFieldValue(
                                                fields[step].name.split("."),
                                                undefined,
                                            )
                                            onValuesChange?.(form.getFieldsValue(true))
                                            setStep(step + 1)
                                        }}
                                    >
                                        {t("entityUi.schemaForm.skip")}
                                    </Button>
                                )}
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("entityUi.schemaForm.previousQuestion")}
                                    className="h-6 w-6 p-0 text-primary"
                                    disabled={step === 0}
                                    onClick={() => setStep(step - 1)}
                                >
                                    <CaretLeft size={12} />
                                </Button>
                                <span className="text-meta tabular-nums text-muted-foreground">
                                    {`${Math.min(step + 1, fields.length)}/${fields.length}`}
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={
                                        onReview
                                            ? t("entityUi.schemaForm.onReview")
                                            : t("entityUi.schemaForm.nextQuestion")
                                    }
                                    className="h-6 w-6 p-0 text-primary"
                                    disabled={onReview}
                                    onClick={() => setStep(step + 1)}
                                >
                                    <CaretRight size={12} />
                                </Button>
                            </div>
                        </div>
                        {fields.map((field, i) => (
                            <div
                                key={field.name}
                                ref={(el) => {
                                    stepRefs.current[i] = el
                                }}
                                className={step === i ? undefined : "hidden"}
                            >
                                {/* No auto-advance on pick — the user pages with Next / arrows so a
                                    choice never skips ahead before they've seen the next question. */}
                                <SchemaFormField field={field} hideLabel disabled={disabled} />
                            </div>
                        ))}
                        {onReview && (
                            <div ref={reviewRef} className="flex flex-col gap-1">
                                {fields.map((field, i) => {
                                    const value = form.getFieldValue(field.name.split("."))
                                    const empty =
                                        value === undefined ||
                                        value === null ||
                                        value === "" ||
                                        (Array.isArray(value) && value.length === 0)
                                    return (
                                        <div
                                            key={field.name}
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => setStep(i)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") setStep(i)
                                            }}
                                            className="flex cursor-pointer items-center justify-between gap-3 rounded-md bg-secondary px-3 py-2 hover:bg-accent"
                                        >
                                            <span className="text-meta text-muted-foreground">
                                                {field.label}
                                            </span>
                                            {empty && field.required ? (
                                                <span className="text-meta text-destructive">
                                                    {t("entityUi.schemaForm.required")}
                                                </span>
                                            ) : (
                                                <span className="text-meta max-w-[60%] truncate">
                                                    {formatReviewValue(field, value)}
                                                </span>
                                            )}
                                        </div>
                                    )
                                })}
                            </div>
                        )}
                    </div>
                ) : (
                    // The fields are siblings with no chrome between them, so the column has to
                    // own the rhythm: without it a label sat directly under the control above it
                    // and the stack read as one run-on field.
                    <div className="flex flex-col gap-4">
                        {requiredFields.map((field) => (
                            <SchemaFormField key={field.name} field={field} disabled={disabled} />
                        ))}

                        {/* The collapse de-emphasizes optional EXTRAS below required fields; with no
                    required fields there is nothing to de-emphasize, so render inline. */}
                        {flat || requiredFields.length === 0 ? (
                            optionalFields.map((field) => (
                                <SchemaFormField
                                    key={field.name}
                                    field={field}
                                    disabled={disabled}
                                />
                            ))
                        ) : optionalFields.length === 0 ? null : optionalLabel ? (
                            <OptionalFields label={optionalLabel(optionalFields.length)}>
                                {optionalFields.map((field) => (
                                    <SchemaFormField
                                        key={field.name}
                                        field={field}
                                        disabled={disabled}
                                    />
                                ))}
                            </OptionalFields>
                        ) : (
                            <Accordion type="multiple" variant="ghost" className="-mx-4">
                                <AccordionItem value="optional">
                                    {/* Caret at the end, so the row reads label-first like
                                              every other heading in this form. The sliders name
                                              what is behind it: extras that tune the event, not
                                              more of the fields above. */}
                                    <AccordionTrigger
                                        caret="end"
                                        className="items-center gap-1.5 py-2 text-meta"
                                    >
                                        <span className="flex h-[22px] shrink-0 items-center">
                                            <SlidersHorizontal
                                                aria-hidden
                                                size={13}
                                                className="text-muted-foreground"
                                            />
                                        </span>
                                        <span className="text-meta text-muted-foreground">
                                            {t("entityUi.schemaForm.optionalCount", {
                                                count: optionalFields.length,
                                            })}
                                        </span>
                                    </AccordionTrigger>
                                    {/* forceMount: collapsed fields must stay registered
                                              (schema defaults) — an untouched submit would
                                              silently drop every collapsed default otherwise. */}
                                    <AccordionContent
                                        forceMount
                                        className="data-[state=closed]:hidden"
                                    >
                                        <div className="flex flex-col gap-4">
                                            {optionalFields.map((field) => (
                                                <SchemaFormField
                                                    key={field.name}
                                                    field={field}
                                                    disabled={disabled}
                                                />
                                            ))}
                                        </div>
                                    </AccordionContent>
                                </AccordionItem>
                            </Accordion>
                        )}
                    </div>
                )}
            </Form>
        )
    },
)

SchemaForm.displayName = "SchemaForm"
export default SchemaForm

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Recursively parse stringified JSON in nested form values */
function cleanFormValues(values: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined || value === null || value === "") continue
        if (typeof value === "string") {
            try {
                result[key] = JSON.parse(value)
            } catch {
                result[key] = value
            }
        } else if (Array.isArray(value)) {
            result[key] = value.map((item) => {
                if (typeof item === "object" && item !== null && !Array.isArray(item)) {
                    return cleanFormValues(item as Record<string, unknown>)
                }
                if (typeof item === "string") {
                    try {
                        return JSON.parse(item)
                    } catch {
                        return item
                    }
                }
                return item
            })
        } else if (typeof value === "object") {
            result[key] = cleanFormValues(value as Record<string, unknown>)
        } else {
            result[key] = value
        }
    }
    return result
}

// ---------------------------------------------------------------------------
// Field components
// ---------------------------------------------------------------------------

// Rules, validators and review values are built outside a component's own `t`.
const tNow = createT(schemaFormCatalog)

/** Inline message under an empty required field. Read when the rules are built. */
const requiredMessage = () => tNow("entityUi.schemaForm.neededBeforeRun")

/**
 * A field's label, with its description behind an info icon. Provider schemas ship descriptions
 * that run to several sentences (Gmail's `label_ids` enumerates eleven label constants); rendering
 * them inline buried every control under a paragraph it only needed to read once.
 */
function FieldLabel({field}: {field: FormFieldDescriptor}) {
    return (
        <span className="inline-flex items-center gap-1 text-label font-medium leading-tight">
            <span>{field.label}</span>
            {/* No "Required" marker on the label: every field in these schemas is either needed
                or plainly optional under its own heading, and the word repeated down a column
                read as an error state on a form nobody had filled in yet. The requirement is
                still enforced, and requiredMessage says so at the point it is broken. */}
            {field.description && <HelpTip label={field.label}>{field.description}</HelpTip>}
        </span>
    )
}

/** Enum control with an "Other…" entry that reveals a free-text input (elicitation escape hatch). */
function EnumWithOther({
    value,
    onChange,
    options,
    placeholder,
    allowClear,
    disabled,
}: {
    value?: string
    onChange?: (v: string | undefined) => void
    options: EnumOption[]
    placeholder?: string
    allowClear?: boolean
    disabled?: boolean
}) {
    const t = useT(schemaFormCatalog)
    const offOptions = isOffOptionsValue(value, options)
    const [otherMode, setOtherMode] = useState(offOptions)
    // An off-options value can also arrive AFTER mount (schema `default` via Form initialValue,
    // or a replayed draft) — it must open Other-mode with the text prefilled.
    useEffect(() => {
        if (isOffOptionsValue(value, options)) setOtherMode(true)
    }, [value, options])
    const selectValue = otherMode ? OTHER_ENUM_OPTION : offOptions ? undefined : value

    return (
        <div className="flex flex-col gap-2">
            <SelectControl
                placeholder={placeholder}
                allowClear={allowClear}
                disabled={disabled}
                value={selectValue}
                onChange={(next) => {
                    if (next === OTHER_ENUM_OPTION) {
                        setOtherMode(true)
                        // No no-op change: emitting undefined here would fire the required rule
                        // the instant the user picks Other…, before they can type.
                        if (value !== undefined) onChange?.(undefined)
                    } else {
                        setOtherMode(false)
                        onChange?.(next)
                    }
                }}
                options={selectOptionsWithOther(options)}
            />
            {otherMode && (
                <Input
                    // Focus only when the user picked "Other…" (value just cleared) — a form
                    // mounting with an off-options default must not steal focus.
                    autoFocus={value == null}
                    disabled={disabled}
                    placeholder={t("entityUi.schemaForm.typeYourAnswer")}
                    value={value ?? ""}
                    onChange={(e) => onChange?.(e.target.value || undefined)}
                />
            )}
        </div>
    )
}

/**
 * Multi-select with the same "Other…" escape hatch as EnumWithOther: picking Other… reveals a
 * text input that appends ONE custom chip (repeatable). Without options (a free string list),
 * it degrades to a chip input — plain typed entries. Off-options values (defaults, replays)
 * render as chips natively.
 */
function MultiEnumWithOther({
    value,
    onChange,
    options,
    placeholder,
    disabled,
}: {
    value?: string[]
    onChange?: (v: string[] | undefined) => void
    options: EnumOption[]
    placeholder?: string
    disabled?: boolean
}) {
    const t = useT(schemaFormCatalog)
    const [otherDraft, setOtherDraft] = useState<string | null>(null)
    const selected = value ?? []

    if (options.length === 0) {
        return (
            <ChipsInput
                placeholder={placeholder}
                disabled={disabled}
                value={selected}
                onChange={onChange}
            />
        )
    }

    const commitDraft = () => {
        const commit = commitCustomValue(selected, otherDraft, true)
        setOtherDraft(null)
        if (commit.changed) onChange?.(commit.value as string[])
    }

    return (
        <div className="flex flex-col gap-2">
            <MultiSelect
                placeholder={placeholder}
                disabled={disabled}
                value={selected}
                onChange={(next: string[]) => {
                    // The "Other…" entry lives outside the value set (extraItem) — a pick opens
                    // the draft input without firing a value change, so the required rule can't
                    // fire before the user types.
                    const {values} = splitOtherFromSelection(next)
                    onChange?.(values)
                }}
                options={selectOptionsWithOther(options).filter(
                    (o) => o.value !== OTHER_ENUM_OPTION,
                )}
                extraItem={{
                    label: t("entityUi.schemaForm.other"),
                    onSelect: () => setOtherDraft(""),
                }}
            />
            {otherDraft !== null && (
                <Input
                    autoFocus
                    disabled={disabled}
                    placeholder={t("entityUi.schemaForm.typeValueAndEnter")}
                    value={otherDraft}
                    onChange={(e) => setOtherDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter") return
                        // preventDefault marks the press handled — the stepper's Enter-advance
                        // must not fire on a chip commit.
                        e.preventDefault()
                        commitDraft()
                    }}
                    onBlur={commitDraft}
                />
            )}
        </div>
    )
}

// Elevation over borders (the providers-grid treatment): unselected cards are borderless
// elevated fills — a stack of outlined boxes reads exhausting in the dark theme. The one
// selected card per group carries the single accent border.
// No accent border — the filled indicator + a stronger fill carry selection. Borders were
// the whole dark-mode problem (nested yellow rectangles once an input sits inside a card).
const choiceCardCls = (selected: boolean) =>
    `flex cursor-pointer items-start gap-2 rounded-lg p-3 transition-colors ${
        selected ? "bg-secondary" : "bg-secondary hover:bg-accent"
    }`

/** Digit hotkey badge (1..9) — pressing the digit selects the card (see the group onKeyDown). */
const DigitBadge = ({digit}: {digit: number}) => (
    <span
        aria-hidden
        className="ml-auto flex shrink-0 items-center self-stretch pl-3 text-meta leading-none text-muted-foreground"
    >
        {digit}
    </span>
)

/** Presentational check/dot — the CARD is the single interactive element (no nested input). */
const CardIndicator = ({checked, multiple}: {checked: boolean; multiple?: boolean}) => (
    <span
        aria-hidden
        className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border border-solid transition-colors ${
            multiple ? "rounded" : "rounded-sm"
        } ${checked ? "border-primary bg-primary" : "border-border-strong bg-background"}`}
    >
        {checked &&
            (multiple ? (
                <Check size={9} className="text-background" />
            ) : (
                <span className="h-1.5 w-1.5 rounded-round bg-background" />
            ))}
    </span>
)

/**
 * Context-ful options rendered as selectable cards (radio semantics; checkbox when `multiple`) —
 * used when any option carries a description a bare Select would flatten. Includes the same
 * "Other…" escape hatch as the Select controls: the last card reveals a free-text input.
 */
function ChoiceCards({
    value,
    onChange,
    options,
    multiple,
    disabled,
    id,
    onPicked,
}: {
    value?: string | string[]
    onChange?: (v: string | string[] | undefined) => void
    options: EnumOption[]
    multiple?: boolean
    disabled?: boolean
    /** Injected by Form.Item so the field label associates with the group. */
    id?: string
    /** Fires after a single-select pick — the stepper auto-advances on it. */
    onPicked?: () => void
}) {
    const t = useT(schemaFormCatalog)
    const otherInputRef = useRef<HTMLInputElement>(null)
    // Multi: pending chip text (commits on Enter/blur). Single: mirror of the committed custom
    // value — the value commits as the user types (typeCustomValue).
    const [otherText, setOtherText] = useState("")
    const selected = multiple
        ? ((value as string[] | undefined) ?? [])
        : value != null
          ? [value as string]
          : []
    const customValues = partitionCustomValues(selected, options)
    const customSingle = customValues[0] ?? ""
    // Single-select custom values also arrive from OUTSIDE the input (schema default, restored
    // draft) and picking a listed card clears them — keep the input mirrored to the value.
    useEffect(() => {
        if (!multiple) setOtherText(customSingle)
    }, [multiple, customSingle])

    const isChecked = (v: string) => selected.includes(v)
    // Roving tabindex: ONE Tab stop per group (the selected card, else the first) — Tab crosses
    // the group in one press; arrows walk the cards inside it.
    const roverIndex = Math.max(
        0,
        options.findIndex((o) => isChecked(o.value)),
    )
    const pick = (v: string) => {
        if (disabled) return
        onChange?.(toggleCardSelection(selected, v, !!multiple))
        if (!multiple) onPicked?.()
    }
    const commitDraft = () => {
        const commit = commitCustomValue(selected, otherText, true)
        setOtherText("")
        if (commit.changed) onChange?.(commit.value)
    }
    const typeOther = (text: string) => {
        setOtherText(text)
        if (multiple) return
        const commit = typeCustomValue(value as string | undefined, text, options)
        if (commit.changed) onChange?.(commit.value)
    }
    const focusOther = () => {
        if (!disabled) otherInputRef.current?.focus()
    }
    const otherActive = customValues.length > 0 || otherText.trim() !== ""

    return (
        <div
            id={id}
            role={multiple ? "group" : "radiogroup"}
            className="flex flex-col gap-2"
            onKeyDown={(e) => {
                // Digit hotkeys 1..9 select the matching card (badge affordance). Never while
                // typing, never with modifiers (browser tab shortcuts).
                if (disabled || e.ctrlKey || e.metaKey || e.altKey) return
                const target = e.target as HTMLElement
                const tag = target.tagName
                // ↑/↓ move focus card-to-card (wrapping); Enter/Space/click select.
                if ((e.key === "ArrowDown" || e.key === "ArrowUp") && tag !== "INPUT") {
                    const cards = Array.from(
                        e.currentTarget.querySelectorAll<HTMLElement>(
                            '[role="radio"], [role="checkbox"]',
                        ),
                    )
                    const current = target.closest<HTMLElement>('[role="radio"], [role="checkbox"]')
                    const at = current ? cards.indexOf(current) : -1
                    if (at < 0) return
                    e.preventDefault()
                    const delta = e.key === "ArrowDown" ? 1 : -1
                    cards[(at + delta + cards.length) % cards.length]?.focus()
                    return
                }
                if (tag === "INPUT" || tag === "TEXTAREA") return
                const hit = resolveDigitSelection(e.key, options)
                if (!hit) return
                e.preventDefault()
                if (hit.kind === "option") pick(hit.value)
                else focusOther()
            }}
        >
            {options.map((o, i) => (
                <div
                    key={o.value}
                    role={multiple ? "checkbox" : "radio"}
                    aria-checked={isChecked(o.value)}
                    tabIndex={disabled ? -1 : i === roverIndex ? 0 : -1}
                    onClick={() => pick(o.value)}
                    onKeyDown={(e) => {
                        // Space selects (checkbox convention). Enter also selects in single mode
                        // but stays unprevented so a stepper host advances on the same press.
                        if (e.key === " ") {
                            e.preventDefault()
                            pick(o.value)
                        } else if (e.key === "Enter" && !multiple) {
                            pick(o.value)
                        }
                    }}
                    className={choiceCardCls(isChecked(o.value))}
                >
                    <CardIndicator checked={isChecked(o.value)} multiple={multiple} />
                    <div className="flex min-w-0 flex-col">
                        <span className="text-label font-medium">{o.label ?? o.value}</span>
                        {o.description && (
                            <span className="text-meta leading-snug text-muted-foreground">
                                {o.description}
                            </span>
                        )}
                    </div>
                    {i < 9 && <DigitBadge digit={i + 1} />}
                </div>
            ))}
            {/* The radio/checkbox role sits on the LABEL, not the card: this card also holds a text
                input, and interactive-inside-interactive is axe `nested-interactive`. */}
            <div onClick={focusOther} className={choiceCardCls(otherActive)}>
                <CardIndicator checked={otherActive} multiple={multiple} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span
                        role={multiple ? "checkbox" : "radio"}
                        aria-checked={otherActive}
                        tabIndex={-1}
                        onKeyDown={(e) => {
                            // Enter/Space on the focused Other card jumps into its input.
                            if (e.target !== e.currentTarget) return
                            if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault()
                                focusOther()
                            }
                        }}
                        className="text-label font-medium"
                    >
                        {t("entityUi.schemaForm.otherCard")}
                    </span>
                    {multiple && customValues.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                            {customValues.map((v) => (
                                <Chip
                                    key={v}
                                    label={v}
                                    disabled={disabled}
                                    onRemove={() => {
                                        const next = selected.filter((x) => x !== v)
                                        onChange?.(next.length ? next : undefined)
                                    }}
                                />
                            ))}
                        </div>
                    )}
                    <Input
                        ref={otherInputRef}
                        disabled={disabled}
                        placeholder={
                            multiple
                                ? t("entityUi.schemaForm.typeAndEnterToAdd")
                                : t("entityUi.schemaForm.typeYourAnswer")
                        }
                        value={otherText}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => typeOther(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key !== "Enter") return
                            e.preventDefault()
                            if (multiple) {
                                // Handled press — the stepper's Enter-advance must not fire on a
                                // chip commit.
                                commitDraft()
                                return
                            }
                            // Single-select parity with picking a listed card: the value already
                            // commits as the user types; Enter trims it and runs the same post-pick
                            // step (auto-advance where a host wires onPicked).
                            const trimmed = otherText.trim()
                            if (!trimmed) return
                            if (otherText !== trimmed) typeOther(trimmed)
                            onPicked?.()
                        }}
                        onBlur={() => {
                            if (multiple) commitDraft()
                            else if (otherText !== otherText.trim()) typeOther(otherText.trim())
                        }}
                        variant="ghost"
                        spellCheck={false}
                        className="bg-background px-2"
                    />
                </div>
                {options.length < 9 && <DigitBadge digit={options.length + 1} />}
            </div>
        </div>
    )
}

/** "+ Add optional filters (2)". The fields stay mounted, so their defaults are in the values. */
function OptionalFields({label, children}: {label: string; children: ReactNode}) {
    const [open, setOpen] = useState(false)
    const Icon = open ? Minus : Plus
    return (
        <div className="flex flex-col gap-4">
            <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="-my-1 -ml-1 gap-1.5 self-start px-2"
            >
                <Icon aria-hidden className="size-3.5" />
                {label}
            </Button>
            <div className={open ? "flex flex-col gap-4" : "hidden"}>{children}</div>
        </div>
    )
}

/** ScheduleBuilderField is controlled on a cron STRING and cannot take undefined. The form value
 * is seeded via cronInitialValue, so the fallback only covers a post-mount clear (stepper Skip). */
function CronField({value, onChange}: {value?: string; onChange?: (cron: string) => void}) {
    return <ScheduleBuilderField value={value || DEFAULT_CRON} onChange={(c) => onChange?.(c)} />
}

/** Compact review-row value: option labels, joined chips, Yes/No, formatted dates. */
export function formatReviewValue(field: FormFieldDescriptor, value: unknown): string {
    if (value === undefined || value === null || value === "") return "—"
    if (field.format === "cron" && typeof value === "string") {
        try {
            return summarizeSchedule(cronToBuilder(value).state, scheduleTextNow())
        } catch {
            return value
        }
    }
    if (Array.isArray(value)) return value.map(String).join(", ") || "—"
    if (typeof value === "object" && typeof (value as {format?: unknown}).format === "function")
        return (value as {format: (f: string) => string}).format("YYYY-MM-DD HH:mm")
    if (typeof value === "boolean")
        return value ? tNow("entityUi.schemaForm.yes") : tNow("entityUi.schemaForm.no")
    const meta = field.enumOptions?.find((o) => o.value === value)
    return meta?.label ?? String(value)
}

function SchemaFormField({
    field,
    depth = 0,
    hideLabel,
    onAnswered,
    disabled,
}: {
    field: FormFieldDescriptor
    depth?: number
    /** Stepper mode renders the question as a header above the control — no field label. */
    hideLabel?: boolean
    /** Stepper mode: a completed single-select answer auto-advances to the next question. */
    onAnswered?: () => void
    /** Threaded explicitly — the replaced leaves don't read antd's Form disabled context. */
    disabled?: boolean
}) {
    const rules = field.required ? [{required: true, message: requiredMessage()}] : []
    const label = hideLabel ? undefined : <FieldLabel field={field} />

    // Object with nested children → render in a collapsible section
    if (field.type === "object" && field.children && field.children.length > 0) {
        return (
            <Accordion
                type="multiple"
                variant="ghost"
                defaultValue={field.required ? ["obj"] : undefined}
                className={depth > 0 ? "-mx-2 border-l border-border ml-2" : "-mx-4 mb-2"}
            >
                <AccordionItem value="obj">
                    <AccordionTrigger className="py-2">
                        <div className="flex flex-col leading-tight">
                            <span className="font-medium">
                                {field.label}
                                {field.required && <span className="text-destructive ml-1">*</span>}
                            </span>
                            {field.description && (
                                <span className="text-meta leading-snug text-muted-foreground">
                                    {field.description}
                                </span>
                            )}
                        </div>
                    </AccordionTrigger>
                    <AccordionContent forceMount className="data-[state=closed]:hidden">
                        {field.children.map((child) => (
                            <SchemaFormField
                                key={child.name}
                                field={child}
                                depth={depth + 1}
                                disabled={disabled}
                            />
                        ))}
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        )
    }

    // Free-form object or array → JSON editor
    if ((field.type === "object" || field.type === "array") && field.freeform) {
        return (
            <FormItem
                name={field.name.split(".")}
                label={label}
                rules={[
                    ...rules,
                    {
                        validator: async (_, value) => {
                            if (!value) return
                            try {
                                JSON.parse(value)
                            } catch {
                                throw new Error(tNow("entityUi.schemaForm.mustBeValidJson"))
                            }
                        },
                    },
                ]}
            >
                <JsonFieldEditor
                    disabled={disabled}
                    placeholder={field.type === "object" ? '{"key": "value"}' : '[{"item": 1}]'}
                />
            </FormItem>
        )
    }

    // Multi-select (elicitation, openEnums): string-items arrays render as a chip picker,
    // upgraded to checkbox choice cards when the options carry descriptions.
    if (field.type === "array" && field.multiple) {
        return (
            <FormItem
                name={field.name.split(".")}
                label={label}
                rules={rules}
                initialValue={field.default}
            >
                {wantsChoiceCards(field) ? (
                    <ChoiceCards multiple options={enumOptionsOf(field)} disabled={disabled} />
                ) : (
                    <MultiEnumWithOther
                        options={enumOptionsOf(field)}
                        placeholder={field.label}
                        disabled={disabled}
                    />
                )}
            </FormItem>
        )
    }

    // Array with structured item schema → Form.List with add/remove
    if (field.type === "array") {
        return (
            <ArrayField
                field={field}
                rules={rules}
                depth={depth}
                hideLabel={hideLabel}
                disabled={disabled}
            />
        )
    }

    switch (field.type) {
        case "boolean":
            return (
                <FormItem
                    name={field.name.split(".")}
                    label={label}
                    valuePropName="checked"
                    initialValue={field.default ?? false}
                >
                    <FormSwitch size="sm" disabled={disabled} />
                </FormItem>
            )

        case "number":
            return (
                <FormItem
                    name={field.name.split(".")}
                    label={label}
                    rules={rules}
                    initialValue={field.default}
                >
                    <InputNumber className="w-full" placeholder={field.label} disabled={disabled} />
                </FormItem>
            )

        case "enum":
            return (
                <FormItem
                    name={field.name.split(".")}
                    label={label}
                    rules={rules}
                    initialValue={field.default}
                >
                    {wantsChoiceCards(field) ? (
                        <ChoiceCards
                            options={enumOptionsOf(field)}
                            onPicked={onAnswered}
                            disabled={disabled}
                        />
                    ) : field.allowCustomEnum ? (
                        <EnumWithOther
                            options={enumOptionsOf(field)}
                            placeholder={field.label}
                            allowClear={!field.required}
                            disabled={disabled}
                        />
                    ) : (
                        <SelectControl
                            placeholder={field.label}
                            allowClear={!field.required}
                            disabled={disabled}
                            options={(field.enumValues ?? []).map((v) => ({value: v, label: v}))}
                        />
                    )}
                </FormItem>
            )

        default:
            // Format-aware controls appear only when the host opted in via `formats`.
            if (field.format === "cron") {
                // Seed the displayed schedule as the value — the builder has no empty state,
                // so an unseeded required field would look answered while Accept stays disabled.
                return (
                    <FormItem
                        name={field.name.split(".")}
                        label={label}
                        rules={rules}
                        initialValue={cronInitialValue(field.default)}
                    >
                        <CronField />
                    </FormItem>
                )
            }
            if (field.format === "time") {
                return (
                    <FormItem
                        name={field.name.split(".")}
                        label={label}
                        rules={rules}
                        initialValue={field.default}
                    >
                        <TimePicker disabled={disabled} />
                    </FormItem>
                )
            }
            if (field.format === "date" || field.format === "date-time") {
                // No initialValue: a wire default is an ISO STRING and the control emits dayjs —
                // date fields render empty; other types prefill.
                return (
                    <FormItem name={field.name.split(".")} label={label} rules={rules}>
                        <DateTimeInput
                            showTime={field.format === "date-time"}
                            disabled={disabled}
                        />
                    </FormItem>
                )
            }
            if (field.format === "multiline") {
                return (
                    <FormItem
                        name={field.name.split(".")}
                        label={label}
                        rules={rules}
                        initialValue={field.default}
                    >
                        {/* Autosize owns the height, so there is no grabber to drag off the card. */}
                        <AutosizeTextarea
                            autoSize={{minRows: 3, maxRows: 20}}
                            placeholder={field.label}
                            disabled={disabled}
                        />
                    </FormItem>
                )
            }
            return (
                <FormItem
                    name={field.name.split(".")}
                    label={label}
                    rules={[
                        ...rules,
                        ...(field.format === "email" ? [{type: "email" as const}] : []),
                        ...(field.format === "uri" ? [{type: "url" as const}] : []),
                    ]}
                    initialValue={field.default}
                >
                    <Input placeholder={field.label} disabled={disabled} />
                </FormItem>
            )
    }
}

// ---------------------------------------------------------------------------
// Array field with Form.List (add / remove)
// ---------------------------------------------------------------------------

function ArrayField({
    field,
    rules,
    depth,
    hideLabel,
    disabled,
}: {
    field: FormFieldDescriptor
    rules: {required: boolean; message: string}[]
    depth: number
    hideLabel?: boolean
    disabled?: boolean
}) {
    const t = useT(schemaFormCatalog)
    const namePath = field.name.split(".")
    const hasObjectItems = !!field.itemChildren && field.itemChildren.length > 0
    const primitiveItemType = field.itemSchema?.type as string | undefined

    return (
        <div className={depth > 0 ? "ml-2 border-l border-border pl-3 mb-3" : "mb-3"}>
            {!hideLabel && (
                <div className="flex items-center justify-between mb-2">
                    <div className="flex flex-col leading-tight">
                        <span className="font-medium">
                            {field.label}
                            {field.required && <span className="text-destructive ml-1">*</span>}
                        </span>
                        {field.description && (
                            <span className="text-meta font-normal leading-snug text-muted-foreground">
                                {field.description}
                            </span>
                        )}
                    </div>
                </div>
            )}

            <List
                name={namePath}
                rules={
                    rules.length > 0
                        ? [
                              {
                                  validator: async (_, value) => {
                                      if (field.required && (!value || value.length === 0)) {
                                          throw new Error(
                                              tNow("entityUi.schemaForm.atLeastOneRequired", {
                                                  label: field.label,
                                              }),
                                          )
                                      }
                                  },
                              },
                          ]
                        : undefined
                }
            >
                {(fields, {add, remove}) => (
                    <div className="flex flex-col gap-2">
                        {fields.length === 0 && (
                            <span className="text-meta text-muted-foreground">
                                {t("entityUi.schemaForm.noItemsAdded")}
                            </span>
                        )}

                        {fields.map(({key, name}) =>
                            hasObjectItems ? (
                                <ArrayObjectItem
                                    key={key}
                                    name={name}
                                    itemChildren={field.itemChildren!}
                                    onRemove={() => remove(name)}
                                    disabled={disabled}
                                />
                            ) : (
                                <div key={key} className="flex items-start gap-2">
                                    <FormItem name={[name]} className="!mb-0 flex-1">
                                        {primitiveItemType === "number" ||
                                        primitiveItemType === "integer" ? (
                                            <InputNumber
                                                className="w-full"
                                                placeholder={t(
                                                    "entityUi.schemaForm.itemPlaceholder",
                                                    {label: field.label},
                                                )}
                                                disabled={disabled}
                                            />
                                        ) : (
                                            <Input
                                                placeholder={t(
                                                    "entityUi.schemaForm.itemPlaceholder",
                                                    {label: field.label},
                                                )}
                                                disabled={disabled}
                                            />
                                        )}
                                    </FormItem>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("entityUi.schemaForm.removeItem")}
                                        onClick={() => remove(name)}
                                        disabled={disabled}
                                        className="mt-0.5 opacity-50 hover:opacity-100"
                                    >
                                        <MinusCircle size={16} />
                                    </Button>
                                </div>
                            ),
                        )}

                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => add(hasObjectItems ? {} : undefined)}
                            disabled={disabled}
                            className="self-start"
                        >
                            <Plus size={14} />
                            {t("entityUi.schemaForm.addLabel", {label: field.label})}
                        </Button>
                    </div>
                )}
            </List>
        </div>
    )
}

// ---------------------------------------------------------------------------
// Array item that is an object with structured fields
// ---------------------------------------------------------------------------

function ArrayObjectItem({
    name,
    itemChildren,
    onRemove,
    disabled,
}: {
    name: number
    itemChildren: FormFieldDescriptor[]
    onRemove: () => void
    disabled?: boolean
}) {
    const t = useT(schemaFormCatalog)
    return (
        <Accordion
            type="multiple"
            variant="ghost"
            defaultValue={["item"]}
            className="relative -mx-2 rounded-lg border border-solid border-border"
        >
            {/* antd Collapse `extra` slot — a button can't nest in the Radix trigger button,
                so the remove action overlays the header's right edge instead. */}
            <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("entityUi.schemaForm.removeObjectItem")}
                disabled={disabled}
                onClick={(e) => {
                    e.stopPropagation()
                    onRemove()
                }}
                className="absolute right-2 top-1.5 z-10 opacity-50 hover:opacity-100"
            >
                <MinusCircle size={14} />
            </Button>
            <AccordionItem value="item">
                <AccordionTrigger className="py-2">
                    <span className="text-meta">Item {name + 1}</span>
                </AccordionTrigger>
                <AccordionContent forceMount className="data-[state=closed]:hidden">
                    {itemChildren.map((child) => {
                        const childRules = child.required
                            ? [{required: true, message: requiredMessage()}]
                            : []
                        const childLabel = <FieldLabel field={child} />

                        // Nested object within array item
                        if (
                            child.type === "object" &&
                            child.children &&
                            child.children.length > 0
                        ) {
                            return (
                                <Accordion
                                    key={child.name}
                                    type="multiple"
                                    variant="ghost"
                                    className="-mx-2 ml-2 border-l border-border"
                                >
                                    <AccordionItem value="nested">
                                        <AccordionTrigger className="py-2">
                                            <span className="font-medium">{child.label}</span>
                                        </AccordionTrigger>
                                        <AccordionContent
                                            forceMount
                                            className="data-[state=closed]:hidden"
                                        >
                                            {child.children.map((gc) => (
                                                <FormItem
                                                    key={gc.name}
                                                    name={[name, ...gc.name.split(".")]}
                                                    label={<FieldLabel field={gc} />}
                                                    rules={
                                                        gc.required
                                                            ? [
                                                                  {
                                                                      required: true,
                                                                      message: requiredMessage(),
                                                                  },
                                                              ]
                                                            : []
                                                    }
                                                >
                                                    <Input
                                                        placeholder={gc.label}
                                                        disabled={disabled}
                                                    />
                                                </FormItem>
                                            ))}
                                        </AccordionContent>
                                    </AccordionItem>
                                </Accordion>
                            )
                        }

                        if (child.type === "boolean") {
                            return (
                                <FormItem
                                    key={child.name}
                                    name={[name, child.name]}
                                    label={childLabel}
                                    valuePropName="checked"
                                    initialValue={child.default ?? false}
                                >
                                    <FormSwitch size="sm" disabled={disabled} />
                                </FormItem>
                            )
                        }

                        if (child.type === "number") {
                            return (
                                <FormItem
                                    key={child.name}
                                    name={[name, child.name]}
                                    label={childLabel}
                                    rules={childRules}
                                    initialValue={child.default}
                                >
                                    <InputNumber
                                        className="w-full"
                                        placeholder={child.label}
                                        disabled={disabled}
                                    />
                                </FormItem>
                            )
                        }

                        if (child.type === "enum") {
                            return (
                                <FormItem
                                    key={child.name}
                                    name={[name, child.name]}
                                    label={childLabel}
                                    rules={childRules}
                                    initialValue={child.default}
                                >
                                    <SelectControl
                                        placeholder={child.label}
                                        disabled={disabled}
                                        options={(child.enumValues ?? []).map((v) => ({
                                            value: v,
                                            label: v,
                                        }))}
                                    />
                                </FormItem>
                            )
                        }

                        // Default: string input
                        return (
                            <FormItem
                                key={child.name}
                                name={[name, child.name]}
                                label={childLabel}
                                rules={childRules}
                                initialValue={child.default}
                            >
                                <Input placeholder={child.label} disabled={disabled} />
                            </FormItem>
                        )
                    })}
                </AccordionContent>
            </AccordionItem>
        </Accordion>
    )
}

// ---------------------------------------------------------------------------
// JSON editor for free-form object/array fields
// ---------------------------------------------------------------------------

function JsonFieldEditor({
    value,
    onChange,
    placeholder,
    disabled,
}: {
    value?: string
    onChange?: (value: string) => void
    placeholder?: string
    disabled?: boolean
}) {
    const handleChange = useCallback(
        ({textContent}: {textContent: string}) => {
            onChange?.(textContent)
        },
        [onChange],
    )

    return (
        <div className="rounded-lg border border-solid border-border overflow-hidden">
            <Editor
                initialValue={value || placeholder || "{}"}
                onChange={handleChange}
                codeOnly
                showToolbar={false}
                language="json"
                dimensions={{width: "100%", height: 120}}
                disabled={disabled}
            />
        </div>
    )
}
