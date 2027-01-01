import {useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {
    buildAcceptResult,
    buildDeclineResult,
    buildElicitationSteps,
    isField,
    isOnScreen,
    isOverlayOpen,
    isStepAnswered,
    parseElicitationPayload,
    serializeElicitationContent,
    type ElicitationRequestPayload,
} from "@agenta/shared/utils"
import {IconTile} from "@agenta/ui/composed"
import {IconSegment, useDockPhone, useDockPhoneWindow} from "@agenta/ui/dock"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, Kbd, Tooltip, TooltipContent, TooltipTrigger} from "@agenta/ui/ui"
import {ArrowBendDownRight, Cards, ChatCircleDots, Rows, X} from "@phosphor-icons/react"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import {ElicitationControl} from "../../components/elicitation/ElicitationControl"
import {
    MAX_DIGIT_ROWS,
    isMultiSelect,
    optionRowsFor,
    rowValue,
    selectedRowFor,
} from "../../components/elicitation/options"
import {useElicitationLayout, type ElicitationLayout} from "../../hooks/useElicitationLayout"
import {useElicitationStepper} from "../../hooks/useElicitationStepper"
import type {ClientToolMeta} from "../../skin"
import {useAccessFooter} from "../access"
import {DockShell, type DockAction, type DockSheetItem} from "../DockShell"
import {useDockFeatures} from "../features"
import {useDockSlot, useSelfClose} from "../slot"
import type {DockAccess} from "../types"

import {AllQuestions} from "./AllQuestions"
import {OptionList} from "./OptionList"
import {QuestionLabel} from "./QuestionLabel"
import {QuestionMessage} from "./QuestionMessage"
import {QuestionPager} from "./QuestionPager"
import {ReviewList} from "./ReviewList"
import {useProblemText} from "./useProblemText"

export interface QuestionDockProps {
    /** The waiting `request_input` call; `settled` marks one answered in another window. */
    meta: ClientToolMeta
    /** `useElicitationDock().settle`. */
    settle: ClientToolOutputHandler
    /** Who asks: the agent's name. */
    asker: string
    access: DockAccess
    /** The asker's tile (mark-md); a neutral icon when absent. */
    mark?: ReactNode
}

const payloadOf = (input: unknown): ElicitationRequestPayload => {
    const parsed = parseElicitationPayload(input)
    // `useElicitationDock` lists only renderable requests.
    if (!parsed.ok) throw new Error(`QuestionDock got a request it cannot show: ${parsed.reason}`)
    return parsed.payload
}

type AnswerOutput = Record<string, unknown>

/**
 * The dock for a question request: one question, several one at a time with a review, or several
 * all at once. Every answer goes through the slot, so the dock closes at once and comes back with
 * the same values and a banner when the call fails.
 */
/** Whether the caret sits at the start (⌘←) or the end (⌘→) of a text field, with nothing selected. */
const atFieldEdge = (target: EventTarget | null, key: string): boolean => {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return false
    const {selectionStart: start, selectionEnd: end, value} = target
    if (start === null || start !== end) return false
    return key === "ArrowLeft" ? start === 0 : start === value.length
}

export const QuestionDock = ({meta, settle, asker, access, mark}: QuestionDockProps) => {
    const t = useT(chatElicitationCatalog)
    const problemText = useProblemText()
    const slot = useDockSlot()
    const phone = useDockPhone()
    // Touch-only choices (keys, tooltips, autofocus) follow the window, not a narrow pane.
    const touch = useDockPhoneWindow()
    const {phoneSheet} = useDockFeatures()
    const errorId = useId()
    const bodyRef = useRef<HTMLDivElement>(null)
    const otherRef = useRef<HTMLInputElement>(null)

    const payload = useMemo(() => payloadOf(meta.input), [meta.input])
    const form = useMemo(() => buildElicitationSteps(payload), [payload])
    const lost = meta.settled
    const canAnswer = access.kind === "can-answer" && !lost
    const disabled = !canAnswer

    // The slot's answer reads the latest stepper through this ref (the stepper needs `answer`).
    const discardRef = useRef<() => void>(() => undefined)
    const answer = useCallback(
        (output: AnswerOutput, outcome: string) =>
            slot.answer(
                async () => {
                    const landed = await settle({
                        toolName: meta.toolName,
                        toolCallId: meta.toolCallId,
                        output,
                    })
                    if (landed === false) return false
                    discardRef.current()
                    return true
                },
                {outcome, failureText: t("chat.elicitation.submitFailed")},
            ),
        [slot, settle, meta.toolName, meta.toolCallId, t],
    )
    const decline = useCallback(() => {
        if (disabled) return
        void answer(
            buildDeclineResult("Declined the request.") as unknown as AnswerOutput,
            t("chat.elicitation.declined"),
        )
    }, [disabled, answer, t])
    const complete = useCallback(
        (content: Record<string, unknown>) => {
            void answer(
                buildAcceptResult(
                    serializeElicitationContent(payload, content),
                    "Provided the requested input.",
                ) as unknown as AnswerOutput,
                t("chat.elicitation.answered"),
            )
        },
        [answer, payload, t],
    )

    const stepper = useElicitationStepper({form, toolCallId: meta.toolCallId, onComplete: complete})
    discardRef.current = stepper.discardDraft
    const {step, steps, values} = stepper

    const [savedLayout, setLayout] = useElicitationLayout(form.prefersStepper)
    // A phone keeps the request's own layout: it has no segment to switch.
    const layout: ElicitationLayout = phone ? (form.prefersStepper ? "one" : "all") : savedLayout
    const allAtOnce = stepper.isMultiStep && layout === "all"
    const rows = useMemo(() => (allAtOnce ? [] : optionRowsFor(step)), [allAtOnce, step])
    const multi = isMultiSelect(step)
    const pickOne = rows.length > 0 && !multi

    // A keyboard selection on one question shows Send answer, so ↵ never sends by accident.
    const [armed, setArmed] = useState(false)
    const [touched, setTouched] = useState(false)
    const {setWorking} = slot
    useEffect(() => setWorking(touched), [touched, setWorking])

    const setValue = useCallback(
        (name: string, value: unknown) => {
            setTouched(true)
            stepper.setValue(name, value)
        },
        [stepper],
    )

    // Answered in another window: say so, then close.
    const endedTag = t("chat.elicitation.answeredElsewhere")
    useSelfClose(lost, () => true, endedTag)

    const switchLayout = (next: ElicitationLayout) => {
        stepper.clearErrors()
        if (next === "one") {
            const open = steps.findIndex(
                (candidate) =>
                    candidate.required && !isStepAnswered(candidate, values[candidate.name]),
            )
            stepper.goTo(open >= 0 ? open : 0)
        }
        setLayout(next)
    }

    const acceptAll = () => {
        if (disabled) return
        const failing = stepper.acceptAll()
        if (!failing) return
        requestAnimationFrame(() => {
            const group = Array.from(
                bodyRef.current?.querySelectorAll<HTMLElement>("[data-question]") ?? [],
            ).find((candidate) => candidate.dataset.question === failing)
            group?.scrollIntoView?.({block: "nearest"})
            group
                ?.querySelector<HTMLElement>(
                    "[data-elicitation-chip][tabindex='0'], input, textarea, button",
                )
                ?.focus({preventScroll: true})
        })
    }

    const primary = () => {
        if (disabled) return
        if (allAtOnce) return acceptAll()
        stepper.primary()
    }

    /** A pick-one row: one question sends, one at a time moves on. */
    const pickRow = (index: number) => {
        const row = rows[index]
        if (!step || !row || disabled) return
        if (row.value === null) {
            otherRef.current?.focus({preventScroll: true})
            return
        }
        setTouched(true)
        if (multi) return stepper.toggle(step.name, row.value)
        stepper.pick(step.name, rowValue(step, row))
    }

    /** Selects a pick-one row without sending or moving on. */
    const selectRow = (index: number) => {
        const row = rows[index]
        if (!step || !row) return
        stepper.setCursor(index)
        if (row.value === null) return
        setValue(step.name, rowValue(step, row))
        if (stepper.submitsOnPick) setArmed(true)
    }

    // Digits, arrows, Home, End, Space, ↵ and ⌘← ⌘→ on the dock in front; a field passes on only
    // ⌘← at its start and ⌘→ at its end, so the caret moves first.
    const keysRef = useRef<(event: KeyboardEvent) => void>(() => undefined)
    keysRef.current = (event) => {
        const root = bodyRef.current?.closest<HTMLElement>("[data-dock]")
        if (!root || event.defaultPrevented || event.repeat || isOverlayOpen()) return
        if (!isOnScreen(root) || !slot.ownsKeys(root)) return
        const target = event.target
        const inside = target instanceof Node && root.contains(target)
        if (!inside && target !== document.body) return
        const mod = event.metaKey || event.ctrlKey
        const pages = mod && (event.key === "ArrowLeft" || event.key === "ArrowRight")
        if (isField(target) && !(pages && atFieldEdge(target, event.key))) return
        const onButton = target instanceof HTMLElement && target.tagName === "BUTTON"

        if (
            mod &&
            stepper.isMultiStep &&
            (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
            event.preventDefault()
            // → only to a question already seen, as the pager's ›.
            if (event.key === "ArrowLeft") stepper.back()
            else if (stepper.canGoForward) stepper.forward()
            return
        }
        if (mod || event.altKey) return

        if (stepper.isReview) {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
            const buttons = Array.from(
                root.querySelectorAll<HTMLButtonElement>("[data-review-row]"),
            )
            const at = buttons.findIndex((button) => button === target)
            const next =
                (at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
            event.preventDefault()
            buttons[at < 0 ? 0 : next]?.focus()
            return
        }
        if (!step || rows.length === 0) return

        const cursor = stepper.cursor
        if (/^[1-9]$/.test(event.key)) {
            const index = Number(event.key) - 1
            if (multi || index >= Math.min(rows.length, MAX_DIGIT_ROWS)) return
            event.preventDefault()
            stepper.setCursor(index)
            pickRow(index)
            return
        }
        if (onButton) return
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            const next = (cursor + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
            if (stepper.submitsOnPick) selectRow(next)
            else stepper.setCursor(next)
            return
        }
        if (event.key === "Home" || event.key === "End") {
            event.preventDefault()
            stepper.setCursor(event.key === "Home" ? 0 : rows.length - 1)
            return
        }
        if (event.key === " ") {
            event.preventDefault()
            if (multi) pickRow(cursor)
            else selectRow(cursor)
            return
        }
        if (event.key === "Enter") {
            event.preventDefault()
            if (rows[cursor]?.value === null || multi || !stepper.submitsOnPick) {
                pickRow(cursor)
                return
            }
            // One question: the first ↵ selects the row under the cursor, the next sends it.
            if (selectedRowFor(step, values[step.name]) === cursor) primary()
            else selectRow(cursor)
        }
    }
    const live = slot.front && canAnswer && !allAtOnce
    useEffect(() => {
        if (!live) return
        const onKeyDown = (event: KeyboardEvent) => keysRef.current(event)
        document.addEventListener("keydown", onKeyDown)
        return () => document.removeEventListener("keydown", onKeyDown)
    }, [live])

    // A list that shows takes focus when focus is nowhere or already in this dock.
    const stepKey = allAtOnce ? "all" : (step?.name ?? "review")
    useEffect(() => {
        if (touch || !canAnswer || rows.length === 0) return
        const list = bodyRef.current?.querySelector<HTMLElement>("[data-option-list]")
        const active = document.activeElement
        const root = bodyRef.current?.closest("[data-dock]")
        if (!list || (active && active !== document.body && !root?.contains(active))) return
        list.focus({preventScroll: true})
    }, [stepKey, touch, canAnswer, rows.length])

    // The review takes focus on its first row, so ↵ from the last field does not drop focus.
    const inReview = stepper.isMultiStep && !allAtOnce && stepper.isReview
    useEffect(() => {
        if (touch || !inReview) return
        const active = document.activeElement
        const root = bodyRef.current?.closest("[data-dock]")
        if (active && active !== document.body && !root?.contains(active)) return
        bodyRef.current
            ?.querySelector<HTMLElement>("[data-review-row]")
            ?.focus({preventScroll: true})
    }, [inReview, touch])

    // A choice error puts the cursor and focus on the first option.
    const choiceProblem = !allAtOnce && stepper.error !== null && rows.length > 0
    const {setCursor} = stepper
    useEffect(() => {
        if (!choiceProblem) return
        setCursor(0)
        bodyRef.current
            ?.querySelector<HTMLElement>("[data-option-list]")
            ?.focus({preventScroll: true})
    }, [choiceProblem, setCursor])

    // --- header ---
    const failed = slot.failure !== null
    const stepCount = stepper.isMultiStep && !allAtOnce
    // The step count lives in the footer pager; all at once says its count as plain meta.
    const count = allAtOnce ? t("chat.elicitation.questions", {count: stepper.total}) : undefined
    const reviewMeta =
        stepCount && stepper.isReview && !lost
            ? [
                  t("chat.elicitation.answeredCount", {count: stepper.answeredCount}),
                  stepper.skippedCount > 0
                      ? t("chat.elicitation.skippedCount", {count: stepper.skippedCount})
                      : null,
              ]
                  .filter(Boolean)
                  .join(", ")
            : undefined
    // A single pick-one question skips with the × in the header (Spec, "Skip one question").
    const headerSkip = !stepper.isMultiStep && pickOne
    const segment = stepper.isMultiStep ? (
        <IconSegment
            label={t("chat.elicitation.layout")}
            value={layout}
            onChange={switchLayout}
            options={[
                {value: "one", icon: <Cards />, tooltip: t("chat.elicitation.layoutOne")},
                {value: "all", icon: <Rows />, tooltip: t("chat.elicitation.layoutAll")},
            ]}
        />
    ) : headerSkip && canAnswer ? (
        <Tooltip delayDuration={400}>
            <TooltipTrigger asChild>
                <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t("chat.elicitation.skipQuestion")}
                    disabled={disabled}
                    onClick={decline}
                    className="text-muted-foreground"
                >
                    <X />
                </Button>
            </TooltipTrigger>
            <TooltipContent>
                {t("chat.elicitation.skipQuestion")}
                <ShortcutKeys id="dock.dismiss" className="ml-1.5" />
            </TooltipContent>
        </Tooltip>
    ) : null

    // --- footer ---
    const sendLabel = (label: string) => (failed ? t("chat.elicitation.tryAgain") : label)
    const primaryLabel = allAtOnce
        ? t("chat.elicitation.sendAnswers")
        : stepper.isReview
          ? t("chat.elicitation.sendAnswers")
          : stepper.isLastQuestion
            ? t("chat.elicitation.reviewAnswers")
            : stepper.isMultiStep
              ? t("chat.elicitation.nextQuestion")
              : t("chat.elicitation.sendAnswer")
    const primaryAction: DockAction = {
        label: sendLabel(primaryLabel),
        role: "primary",
        onPress: primary,
        disabled,
    }
    const showPrimary = !stepper.submitsOnPick || armed || failed || otherTyped(step, values, rows)
    // The all-at-once Skip passes over the question in focus (else the first open one) and moves on.
    const focusedRef = useRef<string | null>(null)
    const skipFocused = () => {
        if (disabled) return
        const open = (name: string) => !stepper.isSkipped(name)
        const focused = steps.find((s) => s.name === focusedRef.current && open(s.name))
        const target = focused ?? steps.find((s) => !stepper.isAnswered(s) && open(s.name))
        if (!target) return
        stepper.skipQuestion(target.name)
        const next = steps[steps.indexOf(target) + 1]
        focusedRef.current = next?.name ?? null
        const body = bodyRef.current
        const group = Array.from(body?.querySelectorAll<HTMLElement>("[data-question]") ?? []).find(
            (candidate) => candidate.dataset.question === next?.name,
        )
        const field = group?.querySelector<HTMLElement>(
            "[data-elicitation-chip][tabindex='0'], input, textarea, button",
        )
        const send = [
            ...(body?.closest("section")?.querySelectorAll<HTMLElement>("footer button") ?? []),
        ].at(-1)
        ;(field ?? send)?.focus()
    }
    const skipAction: DockAction = {
        label: t("chat.elicitation.skip"),
        role: "dismiss",
        variant: "ghost",
        disabled,
        onPress: allAtOnce ? skipFocused : stepCount ? () => !disabled && stepper.skip() : decline,
    }
    // A phone moves Skip of a step form to the ··· sheet.
    const skipInSheet = phone && phoneSheet && stepCount && !stepper.isReview
    const actions: DockAction[] = []
    // Typed Other leaves Send answer alone (board q-other).
    const skipShown = !(stepCount && stepper.isReview) && !headerSkip && !skipInSheet
    if (skipShown && !(pickOne && !stepCount && otherTyped(step, values, rows)))
        actions.push(skipAction)
    if (showPrimary) actions.push(primaryAction)
    const sheet: DockSheetItem[] = []
    if (skipInSheet)
        sheet.push({
            label: skipAction.label,
            sheetIcon: <ArrowBendDownRight />,
            onSelect: skipAction.onPress,
        })
    if (headerSkip && canAnswer)
        sheet.push({
            label: t("chat.elicitation.skipQuestion"),
            sheetIcon: <X />,
            divider: true,
            onSelect: decline,
        })

    const problemCount = allAtOnce ? Object.keys(stepper.errors).length : 0
    const pager =
        stepCount && !stepper.isReview ? (
            <QuestionPager
                position={stepper.position}
                total={stepper.total}
                canGoBack={stepper.canGoBack && !disabled}
                canGoForward={stepper.canGoForward && !disabled}
                tips={!touch}
                onBack={stepper.back}
                onForward={stepper.forward}
            />
        ) : null
    const picks =
        multi && step && Array.isArray(values[step.name])
            ? (values[step.name] as unknown[]).length
            : 0
    // A step form's footer holds the pager alone; one pick-one question shows keys after a keyboard pick.
    const hint = touch ? null : multi ? (
        picks > 0 && !stepCount && !allAtOnce ? (
            t("chat.elicitation.picks", {count: picks})
        ) : null
    ) : pickOne && !stepCount && armed && !otherTyped(step, values, rows) ? (
        <span data-key-hint className="flex items-center gap-1">
            <Kbd className="pt-[1.15px] text-foreground">↑</Kbd>
            <Kbd className="pt-[0.85px] text-foreground">↓</Kbd> {t("chat.elicitation.keyMove")} ·{" "}
            <Kbd className="pt-[3px] text-foreground">↵</Kbd> {t("chat.elicitation.keyPick")}
        </span>
    ) : step?.kind === "multiline" && !stepper.isMultiStep ? (
        <span className="flex items-center gap-1">
            <ShortcutKeys id="dock.primary" className="[&_kbd]:text-foreground" />{" "}
            {t("chat.elicitation.keySend")}
        </span>
    ) : null
    const footer = useAccessFooter(access, actions)
    const footerStart =
        footer.footerStart ??
        (problemCount > 0 ? (
            <span className={cn("text-destructive", LIFT.meta)}>
                {t("chat.elicitation.problems", {count: problemCount})}
            </span>
        ) : pager || hint ? (
            <>
                {pager}
                {hint}
            </>
        ) : null)

    // --- body ---
    const error = !allAtOnce && stepper.error ? problemText(stepper.error) : null
    // A choice says what is missing next to the button that was pressed; a field says it under itself.
    const choiceError = error && rows.length > 0 ? error : null
    const fieldError = error && rows.length === 0 ? error : null
    const body = allAtOnce ? (
        <>
            <QuestionMessage text={form.message} />
            <AllQuestions
                steps={steps}
                values={values}
                errors={stepper.errors}
                phone={phone}
                disabled={disabled}
                isSkipped={stepper.isSkipped}
                onFocusQuestion={(name) => (focusedRef.current = name)}
                onChange={setValue}
            />
        </>
    ) : stepper.isReview ? (
        <>
            <QuestionMessage text={form.message} />
            <ReviewList
                steps={steps}
                values={values}
                isAnswered={stepper.isAnswered}
                disabled={disabled}
                onEdit={stepper.goTo}
            />
        </>
    ) : step ? (
        <>
            {/* One question whose message only repeats it shows the question once. */}
            <QuestionMessage
                text={
                    steps.length === 1 && form.message.trim() === step.label.trim()
                        ? ""
                        : form.message
                }
            />
            <QuestionLabel step={step} clamp={phone} />
            {rows.length > 0 ? (
                <OptionList
                    step={step}
                    rows={rows}
                    value={values[step.name]}
                    cursor={stepper.cursor}
                    phone={phone}
                    disabled={disabled}
                    suggested={
                        step.default !== undefined && !touched
                            ? selectedRowFor(step, step.default)
                            : -1
                    }
                    errorId={choiceError ? errorId : undefined}
                    otherRef={otherRef}
                    onPick={pickRow}
                    onCursor={stepper.setCursor}
                    onOther={(value) => {
                        setValue(step.name, value)
                        // An emptied Other field is no answer: Send goes away again.
                        if (stepper.submitsOnPick) setArmed(String(value ?? "").trim() !== "")
                    }}
                    onSubmit={primary}
                />
            ) : (
                <ElicitationControl
                    step={step}
                    value={values[step.name]}
                    disabled={disabled}
                    errorId={fieldError ? errorId : undefined}
                    autoFocus
                    phone={phone}
                    onChange={(value) => setValue(step.name, value)}
                    onSubmit={primary}
                />
            )}
            {fieldError ? (
                <p id={errorId} className="ag-dock-enter m-0 text-meta text-destructive">
                    {fieldError}
                </p>
            ) : null}
        </>
    ) : null

    return (
        <DockShell
            mark={
                mark ?? (
                    <IconTile aria-hidden>
                        <ChatCircleDots />
                    </IconTile>
                )
            }
            title={asker}
            meta={reviewMeta || count}
            headerEnd={segment}
            sheet={sheet}
            sheetTitle={asker}
            bodyKey={stepKey}
            bodyMotion={stepCount ? stepper.motion : null}
            footerStart={footerStart}
            alert={choiceError ? <span id={errorId}>{choiceError}</span> : undefined}
            actions={footer.actions}
            keys={headerSkip ? {primary, dismiss: decline} : {primary}}
            ended={
                lost
                    ? {tag: endedTag, line: t("chat.elicitation.answeredElsewhereLine")}
                    : undefined
            }
            lock={footer.lock}
        >
            <div
                ref={bodyRef}
                className="flex flex-col gap-2 [&_input]:text-label [&_textarea]:text-label in-data-[phone-scale]:[&_input]:text-body-lg in-data-[phone-scale]:[&_textarea]:text-body-lg"
            >
                {body}
            </div>
        </DockShell>
    )
}

/** Text typed into the Other row of one pick-one question. */
const otherTyped = (
    step: ReturnType<typeof useElicitationStepper>["step"],
    values: Record<string, unknown>,
    rows: ReturnType<typeof optionRowsFor>,
): boolean =>
    Boolean(step) &&
    rows.at(-1)?.value === null &&
    selectedRowFor(step, step ? values[step.name] : undefined) === rows.length - 1
