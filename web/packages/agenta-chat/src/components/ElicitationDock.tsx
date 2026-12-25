/**
 * The docked question card, pinned above the composer.
 *
 * A form of several questions has two layouts, and the person switches between them in the
 * header: every question on one screen with the options as chips and one Accept (the default),
 * or one question at a time with a review (the agent's `x-ag-stepper: true`, or the person's saved
 * pick; see `useElicitationLayout`). Both layouts read and write the same answer state.
 *
 * It replaces an inline transcript card that held every field at once. Two properties are the whole
 * point and must survive any edit:
 *
 *  - **The card never moves the composer.** Every state renders into the same `CARD_MIN_H` box, and
 *    every slot holds its space whether or not it has content: the nav renders disabled on the first
 *    and last question, the counter is tabular, and the error line is permanently mounted and merely
 *    empty. A `return null` on any live branch, or a slot that only appears when filled, reintroduces
 *    the shift. An unrenderable payload never reaches the card (see `useElicitationDock`). The
 *    stepper cluster is decided by the FORM, not by the state, so a one-question form drops it
 *    outright without ever moving mid-answer.
 *  - **It docks like its siblings.** It sits between `ApprovalDock` and `ConnectionDock`, in that
 *    order, because that is also the keyboard precedence (approval > elicitation > connect).
 *
 * Escape here does NOT settle, unlike `ApprovalCard` and `ConnectionDock`. This card owns a text
 * field, and Escape-to-back-out-of-typing is the stronger expectation; dismissing is the header ✕.
 */
import {useCallback, useEffect, useId, useMemo, useRef, useState} from "react"

import {createT, useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {
    buildAcceptResult,
    buildCancelResult,
    buildDeclineResult,
    buildElicitationSteps,
    formatStepValue,
    isStepAnswered,
    parseElicitationPayload,
    serializeElicitationContent,
    shortcutFaces,
    type ElicitationRequestPayload,
    type ElicitationStep,
} from "@agenta/shared/utils"
import {LoadingButton, Segmented, SimpleTooltip} from "@agenta/ui/composed"
import {Button, Spinner} from "@agenta/ui/ui"
import {CaretLeft, CaretRight, Cards, Question, Rows, X} from "@phosphor-icons/react"

import type {ClientToolOutputHandler} from "../clientTools/ClientToolPart"
import type {ElicitationDockState} from "../hooks/useElicitationDock"
import {useElicitationLayout, type ElicitationLayout} from "../hooks/useElicitationLayout"
import {useElicitationStepper} from "../hooks/useElicitationStepper"
import type {ClientToolMeta} from "../skin"

import {ElicitationChoiceChips} from "./elicitation/ElicitationChoiceChips"
import {
    ElicitationControl,
    MAX_DIGIT_ROWS,
    isEditingOutside,
    isMultiSelect,
    optionRowsFor,
    selectedRowFor,
    type OptionRow,
} from "./elicitation/ElicitationControl"

/** The reserved box. Every state fills it, so answering never moves the composer. */
const CARD_MIN_H = 168
/** The control area's floor, so a one-line input reserves as much room as a short option list. */
const CONTROL_MIN_H = 62
/** The one-screen question list scrolls past this; the header and the buttons stay in view. */
const QUESTIONS_MAX_H = "max-h-[50vh] sm:max-h-[min(60vh,520px)]"

/** The reserved box itself: geometry lives here ONCE, so no state can drift out of it. */
const CARD_SURFACE =
    "flex flex-col gap-2 rounded-lg border border-solid border-border-muted bg-background p-3"

export interface ElicitationDockProps {
    elicits: ElicitationDockState
    onOutput: ClientToolOutputHandler
    /** Display label of the tool that parked this, when it isn't the platform's own. */
    askerLabel?: string | null
    /** Touch input: the option list drops its keyboard-cursor hint. */
    touch?: boolean
    /** False while the host keeps the dock mounted purely to animate it closed. */
    active?: boolean
    className?: string
}

const tNow = createT(chatElicitationCatalog)

export const ElicitationDock = ({
    elicits,
    onOutput,
    askerLabel,
    touch,
    active = true,
    className,
}: ElicitationDockProps) => {
    const {front} = elicits
    if (!front) return null
    // Keyed by the parked call: a new question resets every answer, timer and cursor.
    return (
        <div className={className}>
            <ElicitationCard
                key={front.toolCallId}
                meta={front}
                onOutput={onOutput}
                askerLabel={askerLabel}
                touch={touch}
                active={active}
                shortcutsEnabled={elicits.shortcutsEnabled}
            />
        </div>
    )
}

const ElicitationCard = ({
    meta,
    onOutput,
    askerLabel,
    touch,
    active,
    shortcutsEnabled,
}: {
    meta: ClientToolMeta
    onOutput: ClientToolOutputHandler
    askerLabel?: string | null
    touch?: boolean
    active: boolean
    shortcutsEnabled: boolean
}) => {
    const parsed = useMemo(() => parseElicitationPayload(meta.input), [meta.input])

    // One settle per card. `meta.settled` only flips after the host's durable write resolves, so the
    // buttons stay live in between without this latch. `submitting` is the same latch made visible:
    // it stays up after the write lands, because the card only leaves once the transcript catches
    // up, and it drops only when the write fails and the buttons must come back.
    const settledRef = useRef(false)
    const [submitting, setSubmitting] = useState(false)
    const [submissionError, setSubmissionError] = useState<string | null>(null)
    const settle = useCallback(
        (output: Record<string, unknown>) => {
            if (settledRef.current) return
            settledRef.current = true
            setSubmitting(true)
            setSubmissionError(null)
            const failed = (error: unknown) => {
                settledRef.current = false
                setSubmitting(false)
                setSubmissionError(
                    error instanceof Error
                        ? error.message
                        : tNow("chat.elicitation.submitFailedRetry"),
                )
            }
            try {
                void Promise.resolve(
                    onOutput({toolName: meta.toolName, toolCallId: meta.toolCallId, output}),
                )
                    .then((landed) => {
                        // A host that reports the failure itself still resolves; without this the
                        // spinner outlives a write that never landed.
                        if (landed === false)
                            failed(new Error(tNow("chat.elicitation.submitFailed")))
                    })
                    .catch(failed)
            } catch (error) {
                failed(error)
            }
        },
        [onOutput, meta.toolName, meta.toolCallId],
    )

    // Unreachable: the dock never fronts an unrenderable payload. Guards the type only.
    if (!parsed.ok) return null

    return (
        <LiveCard
            payload={parsed.payload}
            meta={meta}
            askerLabel={askerLabel}
            touch={touch}
            active={active}
            shortcutsEnabled={shortcutsEnabled}
            settle={settle}
            submitting={submitting}
            submissionError={submissionError}
        />
    )
}

const toOutput = (result: {action: string; content?: unknown; humanFriendlyMessage?: string}) =>
    result as unknown as Record<string, unknown>

/** Same icon size and gap as ApprovalCard's eyebrow: the two docks stack, so a difference reads
 * as a mistake rather than a distinction. */
const Eyebrow = ({label, children}: {label?: string | null; children?: React.ReactNode}) => {
    const t = useT(chatElicitationCatalog)
    return (
        <div className="flex items-center gap-2">
            <Question size={14} className="shrink-0 text-foreground" />
            <span className="text-label text-foreground">
                {label || t("chat.elicitation.requestInput")}
            </span>
            {children}
        </div>
    )
}

const LiveCard = ({
    payload,
    meta,
    askerLabel,
    touch,
    active,
    shortcutsEnabled,
    settle,
    submitting,
    submissionError,
}: {
    payload: ElicitationRequestPayload
    meta: ClientToolMeta
    askerLabel?: string | null
    touch?: boolean
    active: boolean
    shortcutsEnabled: boolean
    settle: (output: Record<string, unknown>) => void
    /** A settle is in flight: the fired button spins and the others sit out, as in ApprovalCard. */
    submitting: boolean
    submissionError?: string | null
}) => {
    const t = useT(chatElicitationCatalog)
    const cardRef = useRef<HTMLDivElement>(null)
    const form = useMemo(() => buildElicitationSteps(payload), [payload])
    // Which button fired, so the spinner lands on it (the card only reports "submitting").
    const [firedAction, setFiredAction] = useState<
        "primary" | "secondary" | "dismiss" | "pick" | null
    >(null)

    const complete = useCallback(
        (content: Record<string, unknown>) => {
            settle(
                toOutput(
                    buildAcceptResult(
                        serializeElicitationContent(payload, content),
                        "Provided the requested input.",
                    ),
                ),
            )
        },
        [payload, settle],
    )

    const stepper = useElicitationStepper({
        form,
        toolCallId: meta.toolCallId,
        onComplete: complete,
    })
    const {step, steps, values, cursor, isReview} = stepper

    const rows = useMemo(() => optionRowsFor(step), [step])

    // Every question on one screen, or one at a time. Only a form of several questions has the
    // choice; a single question keeps its own card.
    const [layout, setLayout] = useElicitationLayout(form.prefersStepper)
    const allAtOnce = stepper.isMultiStep && layout === "all"

    const settleAnd = useCallback(
        (output: Record<string, unknown>) => {
            stepper.discardDraft()
            settle(output)
        },
        [stepper, settle],
    )

    // Every entry point checks `submitting` itself: `settle` already refuses a second answer, but
    // `settleAnd` discards the draft before it gets there, and a retry after a failed send would
    // come back to an empty form.
    const decline = useCallback(() => {
        if (submitting) return
        setFiredAction("secondary")
        settleAnd(toOutput(buildDeclineResult("Declined the request.")))
    }, [submitting, settleAnd])

    const dismiss = useCallback(() => {
        if (submitting) return
        setFiredAction("dismiss")
        settleAnd(toOutput(buildCancelResult("Dismissed the request.")))
    }, [submitting, settleAnd])

    const primary = useCallback(() => {
        if (submitting) return
        setFiredAction("primary")
        stepper.primary()
    }, [submitting, stepper])

    // "Answer question 2 to send": the first question that failed on Accept.
    const firstFailing = steps.findIndex((candidate) =>
        Object.hasOwn(stepper.errors, candidate.name),
    )
    // The stepper's own error belongs to its current question, which the one-screen layout does
    // not show, so it stays out of that footer.
    const stepperError = allAtOnce ? null : stepper.error

    /** The one-screen Accept: send everything, or bring the first problem into view. */
    const acceptAll = useCallback(() => {
        if (submitting) return
        setFiredAction("primary")
        const failing = stepper.acceptAll()
        if (!failing) return
        setFiredAction(null)
        requestAnimationFrame(() => {
            const question = Array.from(
                cardRef.current?.querySelectorAll<HTMLElement>("[data-elicitation-question]") ?? [],
            ).find((candidate) => candidate.dataset.elicitationQuestion === failing)
            // "nearest" only: anything else scrolls the transcript behind the dock.
            question?.scrollIntoView?.({block: "nearest"})
            question
                ?.querySelector<HTMLElement>(
                    "[data-elicitation-chip][tabindex='0'], input, textarea, button",
                )
                ?.focus({preventScroll: true})
        })
    }, [submitting, stepper])

    /** Switching keeps every answer: both layouts read the same stepper state. */
    const switchLayout = useCallback(
        (next: ElicitationLayout) => {
            if (next === "one") {
                const open = steps.findIndex(
                    (candidate) =>
                        candidate.required && !isStepAnswered(candidate, values[candidate.name]),
                )
                stepper.goTo(open >= 0 ? open : 0)
            }
            setLayout(next)
        },
        [steps, values, stepper, setLayout],
    )

    // A skip with no next step and no review to land on must settle, or the run parks forever.
    const skipStep = useCallback(() => {
        if (submitting) return
        if (!isReview && !stepper.canGoForward) return decline()
        stepper.skip()
    }, [submitting, isReview, stepper, decline])

    const multi = isMultiSelect(step)
    // One question, one row: the click is the answer, and the row it landed on spins in place of
    // a Send button. The keyboard never gets that shortcut: the card can appear under someone
    // typing in the composer, so a digit, an arrow or Space only selects, and Enter sends. The Send
    // button comes back once something is selected that way, and for the trailing "Other" row,
    // which is typed into rather than picked.
    const oneShot = stepper.submitsOnPick
    const selected = selectedRowFor(step, step ? values[step.name] : undefined)
    const otherIndex = rows.length && rows[rows.length - 1].value === null ? rows.length - 1 : -1
    const otherEngaged =
        oneShot && otherIndex >= 0 && (cursor === otherIndex || selected === otherIndex)
    const showSend = !oneShot || otherEngaged || (selected >= 0 && firedAction !== "pick")

    /** Focus the trailing "Other" text field. It is a row you type into, never one you pick. */
    const focusOther = useCallback(
        (index: number) => {
            stepper.setCursor(index)
            requestAnimationFrame(() =>
                cardRef.current
                    ?.querySelector<HTMLInputElement>("[data-elicitation-other]")
                    ?.focus({preventScroll: true}),
            )
        },
        [stepper],
    )

    const pickRow = useCallback(
        (row: OptionRow, index: number, immediate = false) => {
            if (!step) return
            // Digits and Enter used to die here on the Other row, because it carries no value.
            if (row.value === null) return focusOther(index)
            if (multi) return stepper.toggle(step.name, row.value)
            // A one-shot pick settles the card, so it takes the same guard as every other settle
            // path: a second click while the first is in flight must not send a competing answer.
            if (oneShot) {
                if (submitting) return
                setFiredAction("pick")
            }
            const value = step.kind === "boolean" ? row.value === "true" : row.value
            stepper.pick(
                step.name,
                value,
                tNow("chat.elicitation.picked", {label: row.label}),
                index,
                immediate,
            )
        },
        [step, stepper, multi, focusOther, oneShot, submitting],
    )

    /** Select a row on a one-shot form without sending it. The keyboard's half of `pickRow`. */
    const selectRow = useCallback(
        (index: number) => {
            const row = rows[index]
            if (!step || !row) return
            if (row.value === null) return focusOther(index)
            stepper.setValue(step.name, step.kind === "boolean" ? row.value === "true" : row.value)
            stepper.setCursor(index)
        },
        [rows, step, stepper, focusOther],
    )

    // Row-driven steps and the review list put focus on the card itself, so digits and arrows work
    // immediately. Free-text steps focus their input instead (see ElicitationControl). Neither
    // takes focus from the composer: the user typing there keeps typing there.
    useEffect(() => {
        if ((!rows.length && !isReview && !allAtOnce) || !active) return
        const frame = requestAnimationFrame(() => {
            if (isEditingOutside(cardRef.current)) return
            cardRef.current?.focus({preventScroll: true})
        })
        return () => cancelAnimationFrame(frame)
    }, [rows.length, isReview, stepper.index, active, allAtOnce])

    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!active || !shortcutsEnabled || submitting || event.repeat) return
        const mod = event.metaKey || event.ctrlKey
        const target = event.target as HTMLElement | null
        const typing =
            !!target &&
            (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable)

        // The one key that moves the form on, from every step kind and from the review list.
        // Plain Enter belongs to whatever control is focused: a newline in the textarea, the
        // calendar on a date trigger, a pick on an option row, an entry in a chip field.
        if (mod && event.key === "Enter") {
            event.preventDefault()
            if (allAtOnce) acceptAll()
            else primary()
            return
        }
        // On one screen every other key belongs to the focused chip or field.
        if (allAtOnce) {
            if (event.key === "Escape" && typing) (target as HTMLElement).blur()
            return
        }
        if (mod && event.key === "ArrowLeft") {
            event.preventDefault()
            stepper.back()
            return
        }
        if (mod && event.key === "ArrowRight") {
            event.preventDefault()
            stepper.forward()
            return
        }
        if (mod && (event.key === "Backspace" || event.key === "Delete")) {
            event.preventDefault()
            skipStep()
            return
        }
        if (mod) return

        // Escape backs out of typing rather than settling — see the note at the top of this file.
        if (event.key === "Escape") {
            if (stepper.hold) {
                event.preventDefault()
                stepper.cancelHold()
                return
            }
            if (typing) (target as HTMLElement).blur()
            return
        }

        // A focused button (the layout switch, the arrows, Dismiss, Skip) keeps its own keys. The
        // option rows are not buttons, so the question shortcuts below still reach them.
        if (target?.tagName === "BUTTON" && !isReview) return

        // The review screen is a list of answers: walk it and press Enter to go fix one.
        if (isReview) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault()
                stepper.moveCursor(event.key === "ArrowDown" ? 1 : -1, steps.length)
                return
            }
            // Enter belongs to the focused row here — the rows are real buttons, so Tab reaches
            // one and Enter opens that question for editing. Sending is Cmd/Ctrl+Enter, handled
            // above, the same key that advanced every step on the way here.
            return
        }

        // Digits and arrows belong to the input whenever one is focused.
        if (!rows.length || typing) return
        if (/^[1-9]$/.test(event.key)) {
            const index = Number(event.key) - 1
            if (index < Math.min(rows.length, MAX_DIGIT_ROWS)) {
                event.preventDefault()
                // Keyboard picks advance at once: the user meant it, and the hold that protects a
                // misclick just fights fast entry. On a one-shot form advancing IS sending, so the
                // digit only selects.
                if (oneShot) selectRow(index)
                else pickRow(rows[index], index, true)
            }
            return
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            const delta = event.key === "ArrowDown" ? 1 : -1
            // A one-shot form is a radio group, where the arrows move the selection itself. The
            // Other row takes only the cursor: landing on it must not trap the arrows in its field.
            const next = (cursor + delta + rows.length) % rows.length
            if (oneShot && rows[next].value !== null) selectRow(next)
            else stepper.moveCursor(delta, rows.length)
            return
        }
        if (event.key === "Home" || event.key === "End") {
            event.preventDefault()
            stepper.setCursor(event.key === "Home" ? 0 : rows.length - 1)
            return
        }
        // Space toggles the cursor row on a multi-select, matching a real checkbox list.
        if (event.key === " " && multi) {
            event.preventDefault()
            const row = rows[cursor]
            if (row) pickRow(row, cursor)
            return
        }
        if (event.key === " " && oneShot) {
            event.preventDefault()
            selectRow(cursor)
            return
        }
        if (event.key === "Enter") {
            event.preventDefault()
            const row = rows[cursor]
            if (!row) return
            // Enter sends what is selected. With nothing selected yet it selects the lit row
            // first, so a stray Enter cannot send an answer either.
            if (oneShot) {
                if (row.value !== null && selected === cursor) primary()
                else selectRow(cursor)
                return
            }
            pickRow(row, cursor, true)
        }
    }

    return (
        <div
            ref={cardRef}
            data-elicitation-card
            tabIndex={-1}
            role="group"
            aria-label={
                allAtOnce
                    ? t("chat.elicitation.questions")
                    : !step
                      ? t("chat.elicitation.reviewAnswers")
                      : stepper.isMultiStep
                        ? t("chat.elicitation.questionPosition", {
                              position: stepper.position,
                              total: stepper.total,
                          })
                        : t("chat.elicitation.question")
            }
            onKeyDownCapture={onKeyDown}
            onPointerDownCapture={stepper.cancelHold}
            className={`${CARD_SURFACE} outline-none`}
            style={{minHeight: CARD_MIN_H}}
        >
            <Eyebrow label={askerLabel}>
                <div className="ml-auto flex items-center gap-0.5">
                    {stepper.isMultiStep ? (
                        <LayoutSwitch
                            layout={layout}
                            disabled={submitting}
                            onChange={switchLayout}
                        />
                    ) : null}
                    {/* Fixed for the card's life, so hiding it shifts nothing mid-answer. */}
                    {stepper.isMultiStep && !allAtOnce ? (
                        <>
                            <NavButton
                                label={t("chat.elicitation.previousQuestion")}
                                disabled={submitting || !stepper.canGoBack}
                                onClick={stepper.back}
                            >
                                <CaretLeft />
                            </NavButton>
                            <span
                                aria-live="polite"
                                className="min-w-7 text-center text-caption tabular-nums text-muted-foreground"
                            >
                                {stepper.position}/{stepper.total}
                            </span>
                            <NavButton
                                label={t("chat.elicitation.nextQuestion")}
                                disabled={submitting || !stepper.canGoForward}
                                onClick={stepper.forward}
                            >
                                <CaretRight />
                            </NavButton>
                        </>
                    ) : null}
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        title={t("chat.elicitation.dismiss")}
                        aria-label={t("chat.elicitation.dismissRequest")}
                        disabled={submitting && firedAction !== "dismiss"}
                        onClick={dismiss}
                        className={`ml-1 text-muted-foreground hover:text-foreground ${TOUCH_TARGET}`}
                    >
                        {submitting && firedAction === "dismiss" ? (
                            <Spinner aria-hidden className="size-3" />
                        ) : (
                            <X />
                        )}
                    </Button>
                </div>
            </Eyebrow>

            {/* Fixed for the card's life, so it never moves the composer mid-answer. */}
            <p
                data-elicitation-message
                className="m-0 max-h-9 overflow-y-auto text-meta leading-snug text-muted-foreground"
            >
                {form.message}
            </p>

            {stepper.isMultiStep && !allAtOnce ? (
                <div className="flex gap-1" aria-hidden>
                    {steps.map((candidate, index) => (
                        <span
                            key={candidate.name}
                            className={`h-0.5 flex-1 rounded-sm ${
                                index < stepper.position ? "bg-foreground" : "bg-secondary"
                            }`}
                        />
                    ))}
                </div>
            ) : null}

            {/* pb-1 so the control does not sit flush against the actions; the card's own gap
                alone read as cramped under a field. */}
            {allAtOnce ? (
                <QuestionList
                    steps={steps}
                    values={values}
                    errors={stepper.errors}
                    touch={touch}
                    disabled={submitting}
                    onChange={stepper.setValue}
                />
            ) : (
                <div className="flex flex-col gap-2 pb-1" style={{minHeight: CONTROL_MIN_H}}>
                    {isReview ? (
                        <ReviewList stepper={stepper} disabled={submitting} />
                    ) : step ? (
                        <>
                            {/* Capped and scrollable, not clamped: nothing shifts, nothing is lost. */}
                            <span className="block max-h-20 overflow-y-auto text-label font-medium leading-snug sm:max-h-9 sm:leading-tight">
                                {stepper.isMultiStep ? (
                                    <span className="text-foreground">{stepper.position}. </span>
                                ) : null}
                                {step.label}
                                {step.hint ? (
                                    <span className="font-normal text-muted-foreground">
                                        {" "}
                                        · {step.hint}
                                    </span>
                                ) : null}
                            </span>
                            <ElicitationControl
                                step={step}
                                value={values[step.name]}
                                cursor={cursor}
                                touch={touch}
                                disabled={submitting}
                                pending={submitting && firedAction === "pick"}
                                onChange={(value) => stepper.setValue(step.name, value)}
                                onPick={pickRow}
                                onCursor={stepper.setCursor}
                                onSubmit={primary}
                            />
                        </>
                    ) : null}
                </div>
            )}

            <div className="flex flex-row-reverse items-center gap-1">
                {/* Dropped, not disabled, on a one-shot form until the keyboard selects: a click
                    on a row is the Send button. Skip still holds the row's height, so the
                    composer does not move either way. */}
                {allAtOnce || showSend ? (
                    <SimpleTooltip
                        title={
                            touch
                                ? undefined
                                : allAtOnce
                                  ? t("chat.elicitation.acceptAll")
                                  : stepper.primaryLabel === t("chat.elicitation.next")
                                    ? t("chat.elicitation.nextQuestion")
                                    : stepper.primaryLabel
                        }
                        shortcut={shortcutFaces({modifiers: ["mod"], key: "↵"})}
                    >
                        <LoadingButton
                            className={TOUCH_TARGET}
                            disabled={submitting}
                            loading={submitting && firedAction === "primary"}
                            onClick={allAtOnce ? acceptAll : primary}
                        >
                            {allAtOnce ? t("chat.elicitation.accept") : stepper.primaryLabel}
                        </LoadingButton>
                    </SimpleTooltip>
                ) : null}
                {/* On one screen Skip declines the whole form, as Decline does on the review. */}
                <LoadingButton
                    variant="ghost"
                    disabled={submitting}
                    loading={submitting && firedAction === "secondary"}
                    onClick={isReview || allAtOnce ? decline : skipStep}
                >
                    {isReview ? t("chat.elicitation.decline") : t("chat.elicitation.skip")}
                </LoadingButton>
                <span
                    aria-live="polite"
                    className={`mr-auto truncate text-meta ${
                        submissionError || stepperError || (allAtOnce && firstFailing >= 0)
                            ? "text-destructive"
                            : "text-muted-foreground"
                    }`}
                >
                    {submissionError ??
                        (allAtOnce && firstFailing >= 0
                            ? t("chat.elicitation.answerToSend", {position: firstFailing + 1})
                            : null) ??
                        stepperError ??
                        stepper.hold ??
                        ""}
                </span>
            </div>
        </div>
    )
}

/** All questions, or one at a time. The `Segmented` view toggle the list tables use. */
const LayoutSwitch = ({
    layout,
    disabled,
    onChange,
}: {
    layout: ElicitationLayout
    disabled: boolean
    onChange: (layout: ElicitationLayout) => void
}) => {
    const t = useT(chatElicitationCatalog)
    const options = useMemo(
        () => [
            {
                value: "all",
                // A span, not the bare icon: the item turns pointer events off on its svg, which
                // would leave the tooltip with nothing to hover.
                icon: (
                    <SimpleTooltip title={t("chat.elicitation.layoutAll")}>
                        <span className="flex h-full items-center">
                            <Rows size={13} aria-hidden />
                        </span>
                    </SimpleTooltip>
                ),
                className: "aspect-square px-0",
                "aria-label": t("chat.elicitation.layoutAll"),
            },
            {
                value: "one",
                // A span, not the bare icon: the item turns pointer events off on its svg, which
                // would leave the tooltip with nothing to hover.
                icon: (
                    <SimpleTooltip title={t("chat.elicitation.layoutOne")}>
                        <span className="flex h-full items-center">
                            <Cards size={13} aria-hidden />
                        </span>
                    </SimpleTooltip>
                ),
                className: "aspect-square px-0",
                "aria-label": t("chat.elicitation.layoutOne"),
            },
        ],
        [t],
    )
    return (
        <Segmented
            size="sm"
            aria-label={t("chat.elicitation.layout")}
            options={options}
            value={layout}
            disabled={disabled}
            onChange={(next) => onChange(next as ElicitationLayout)}
            className="mr-1 shrink-0"
        />
    )
}

/** Every question on one screen: chips for the options, today's control for everything else. */
const QuestionList = ({
    steps,
    values,
    errors,
    touch,
    disabled,
    onChange,
}: {
    steps: ElicitationStep[]
    values: Record<string, unknown>
    errors: Record<string, string>
    touch?: boolean
    disabled: boolean
    onChange: (name: string, value: unknown) => void
}) => {
    const baseId = useId()
    return (
        <div
            data-elicitation-questions
            className={`flex flex-col gap-4 overflow-y-auto pb-1 ${QUESTIONS_MAX_H}`}
        >
            {steps.map((step, index) => {
                const labelId = `${baseId}-${index}`
                const hasRows = optionRowsFor(step).length > 0
                const error = Object.hasOwn(errors, step.name) ? errors[step.name] : null
                const errorId = error ? `${labelId}-error` : undefined
                return (
                    <div
                        key={step.name}
                        data-elicitation-question={step.name}
                        // The chip row names its own error; other controls get it from here.
                        role={hasRows ? undefined : "group"}
                        aria-labelledby={hasRows ? undefined : labelId}
                        aria-describedby={hasRows ? undefined : errorId}
                        className="flex shrink-0 flex-col gap-1.5"
                    >
                        <span
                            id={labelId}
                            className="block text-label font-medium leading-snug text-foreground"
                        >
                            {index + 1}. {step.label}
                            {step.hint ? (
                                <span className="font-normal text-muted-foreground">
                                    {" "}
                                    · {step.hint}
                                </span>
                            ) : null}
                        </span>
                        {hasRows ? (
                            <ElicitationChoiceChips
                                step={step}
                                value={values[step.name]}
                                labelledBy={labelId}
                                touch={touch}
                                disabled={disabled}
                                errorId={errorId}
                                onChange={(value) => onChange(step.name, value)}
                            />
                        ) : (
                            <ElicitationControl
                                step={step}
                                value={values[step.name]}
                                cursor={0}
                                touch={touch}
                                disabled={disabled}
                                autoFocus={false}
                                shortcutHint={false}
                                onChange={(value) => onChange(step.name, value)}
                                onPick={noop}
                                onCursor={noop}
                                // Enter never sends a whole screen of answers; ⌘↵ does.
                                onSubmit={noop}
                            />
                        )}
                        {error ? (
                            <p id={errorId} className="m-0 text-meta leading-snug text-destructive">
                                {error}
                            </p>
                        ) : null}
                    </div>
                )
            })}
        </div>
    )
}

/** On a touch screen the small buttons take taps 4px around them; the look stays the same. */
const TOUCH_TARGET =
    "pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-2 pointer-coarse:after:content-['']"

const noop = () => undefined

const NavButton = ({
    label,
    disabled,
    onClick,
    children,
}: {
    label: string
    disabled: boolean
    onClick: () => void
    children: React.ReactNode
}) => (
    <Button
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        // Rendered even when there is nowhere to go: a slot that appears on demand shifts the row.
        className={`text-muted-foreground ${TOUCH_TARGET}`}
    >
        {children}
    </Button>
)

const ReviewList = ({
    stepper,
    disabled,
}: {
    stepper: ReturnType<typeof useElicitationStepper>
    disabled: boolean
}) => {
    const t = useT(chatElicitationCatalog)
    return (
        <>
            <span className="text-label font-medium leading-tight">
                {t("chat.elicitation.reviewYourAnswers")}{" "}
                <span className="font-normal text-muted-foreground">
                    · {t("chat.elicitation.answeredCount", {count: stepper.answeredCount})}
                    {stepper.skippedCount > 0
                        ? ` · ${t("chat.elicitation.skippedCount", {count: stepper.skippedCount})}`
                        : ""}
                </span>
            </span>
            <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                {stepper.steps.map((step, index) => (
                    <button
                        key={step.name}
                        type="button"
                        disabled={disabled}
                        onMouseEnter={() => stepper.setCursor(index)}
                        onClick={() => stepper.goTo(index)}
                        // `border-transparent` is load-bearing: the app's button reset paints a border,
                        // so a bare <button> here drew an outline around every row.
                        // shrink-0 for the same reason the option rows carry it: these are flex
                        // children of a capped column, so a long form squashed every row instead of
                        // scrolling — at 25 answers they rendered 24px against a declared 32px.
                        data-elicitation-review-row
                        className={`flex h-8 min-w-0 shrink-0 cursor-pointer items-center justify-between gap-3 rounded-sm border border-transparent bg-transparent px-2 text-left focus-ring-inset ${
                            index === stepper.cursor ? "bg-accent" : ""
                        }`}
                    >
                        <span className="max-w-[55%] shrink-0 truncate text-label text-muted-foreground">
                            {step.label}
                        </span>
                        <span
                            className={`min-w-0 truncate text-label ${
                                stepper.isAnswered(step)
                                    ? "text-foreground"
                                    : "text-muted-foreground"
                            }`}
                        >
                            {stepper.isAnswered(step)
                                ? formatStepValue(step, stepper.values[step.name])
                                : t("chat.elicitation.skipped")}
                        </span>
                    </button>
                ))}
            </div>
        </>
    )
}

export default ElicitationDock
