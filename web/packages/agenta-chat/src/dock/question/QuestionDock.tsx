import {useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {
    buildAcceptResult,
    buildDeclineResult,
    buildElicitationSteps,
    isOnScreen,
    isOverlayOpen,
    isStepAnswered,
    parseElicitationPayload,
    serializeElicitationContent,
    type ElicitationRequestPayload,
} from "@agenta/shared/utils"
import {IconSegment, useDockPhone} from "@agenta/ui/dock"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {cn} from "@agenta/ui/styles"
import {Button, Kbd, Spinner, Tooltip, TooltipContent, TooltipTrigger} from "@agenta/ui/ui"
import {CaretLeft, Cards, ChatCircleDots, Rows, X} from "@phosphor-icons/react"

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
import {DockShell, type DockAction, type DockSheetItem} from "../DockShell"
import {useDockFeatures} from "../features"
import {useDockSlot} from "../slot"
import type {DockAccess} from "../types"

import {AllQuestions} from "./AllQuestions"
import {OptionList} from "./OptionList"
import {QuestionLabel} from "./QuestionLabel"
import {QuestionMessage} from "./QuestionMessage"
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

/** How long a dock that can no longer be answered shows its reason. */
const ENDED_MS = 2000

const payloadOf = (input: unknown): ElicitationRequestPayload => {
    const parsed = parseElicitationPayload(input)
    // `useElicitationDock` lists only renderable requests.
    if (!parsed.ok) throw new Error(`QuestionDock got a request it cannot show: ${parsed.reason}`)
    return parsed.payload
}

const isField = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)

type AnswerOutput = Record<string, unknown>

/**
 * The dock for a question request: one question, several one at a time with a review, or several
 * all at once. Every answer goes through the slot, so the dock closes at once and comes back with
 * the same values and a banner when the call fails.
 */
export const QuestionDock = ({meta, settle, asker, access, mark}: QuestionDockProps) => {
    const t = useT(chatElicitationCatalog)
    const problemText = useProblemText()
    const slot = useDockSlot()
    const phone = useDockPhone()
    const {phoneSheet} = useDockFeatures()
    const errorId = useId()
    const bodyRef = useRef<HTMLDivElement>(null)
    const otherRef = useRef<HTMLInputElement>(null)

    const payload = useMemo(() => payloadOf(meta.input), [meta.input])
    const form = useMemo(() => buildElicitationSteps(payload), [payload])
    const lost = meta.settled
    const canAnswer = access.kind === "can-answer" && !lost
    const disabled = !canAnswer || slot.busy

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
    const answerRef = useRef(slot.answer)
    answerRef.current = slot.answer
    const endedTag = t("chat.elicitation.answeredElsewhere")
    useEffect(() => {
        if (!lost) return
        const timer = setTimeout(
            () => void answerRef.current(() => true, {outcome: endedTag}),
            ENDED_MS,
        )
        return () => clearTimeout(timer)
    }, [lost, endedTag])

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

    // Digits, arrows, Home, End, Space, ↵ and ⌘← ⌘→ on the dock in front, never from a field.
    const keysRef = useRef<(event: KeyboardEvent) => void>(() => undefined)
    keysRef.current = (event) => {
        const root = bodyRef.current?.closest<HTMLElement>("[data-dock]")
        if (!root || event.defaultPrevented || event.repeat || isOverlayOpen()) return
        if (!isOnScreen(root) || !slot.ownsKeys(root)) return
        const target = event.target
        const inside = target instanceof Node && root.contains(target)
        if (!inside && target !== document.body) return
        if (isField(target)) return
        const mod = event.metaKey || event.ctrlKey
        const onButton = target instanceof HTMLElement && target.tagName === "BUTTON"

        if (
            mod &&
            stepper.isMultiStep &&
            (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
            event.preventDefault()
            if (event.key === "ArrowLeft") stepper.back()
            else if (!stepper.isReview) primary()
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
        if (phone || !canAnswer || rows.length === 0) return
        const list = bodyRef.current?.querySelector<HTMLElement>("[data-option-list]")
        const active = document.activeElement
        const root = bodyRef.current?.closest("[data-dock]")
        if (!list || (active && active !== document.body && !root?.contains(active))) return
        list.focus({preventScroll: true})
    }, [stepKey, phone, canAnswer, rows.length])

    // --- header ---
    const failed = slot.failure !== null
    const stepCount = stepper.isMultiStep && !allAtOnce
    const badge = allAtOnce
        ? t("chat.elicitation.questions", {count: stepper.total})
        : !stepCount
          ? undefined
          : stepper.isReview
            ? t("chat.elicitation.review")
            : t(phone ? "chat.elicitation.stepOf" : "chat.elicitation.questionOf", {
                  position: stepper.position,
                  total: stepper.total,
              })
    // A single pick-one question skips with the × in the header.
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
    const skipAction: DockAction = {
        label: t("chat.elicitation.skip"),
        role: "dismiss",
        variant: "ghost",
        disabled,
        onPress: stepCount ? () => !disabled && stepper.skip() : decline,
    }
    // A phone moves Skip of a step form, and the × of one question, to the ··· sheet.
    const skipInSheet = phone && phoneSheet && stepCount && !stepper.isReview
    const actions: DockAction[] = []
    if (!stepper.isReview && !headerSkip && !skipInSheet) actions.push(skipAction)
    if (showPrimary) actions.push(primaryAction)
    const sheet: DockSheetItem[] = []
    if (skipInSheet) sheet.push({label: skipAction.label, onSelect: skipAction.onPress})
    if (headerSkip && canAnswer)
        sheet.push({label: t("chat.elicitation.skipQuestion"), onSelect: decline})

    const problemCount = allAtOnce ? Object.keys(stepper.errors).length : 0
    const back =
        stepCount && stepper.canGoBack ? (
            <Tooltip delayDuration={400}>
                <TooltipTrigger asChild>
                    <Button
                        size={phone ? "icon" : "sm"}
                        variant="ghost"
                        aria-label={t("chat.elicitation.back")}
                        disabled={disabled}
                        onClick={stepper.back}
                        className={cn(
                            "text-muted-foreground [&_svg]:size-3.5",
                            phone ? "-ml-2" : "-ml-1 gap-1.5 pl-[3px] pr-2",
                        )}
                    >
                        <CaretLeft />
                        {phone ? null : t("chat.elicitation.back")}
                    </Button>
                </TooltipTrigger>
                {phone ? null : (
                    <TooltipContent>
                        {t("chat.elicitation.previousQuestion")}
                        <ShortcutKeys id="form.step" className="ml-1.5" />
                    </TooltipContent>
                )}
            </Tooltip>
        ) : null
    const picks =
        multi && step && Array.isArray(values[step.name])
            ? (values[step.name] as unknown[]).length
            : 0
    const hint = phone ? null : multi ? (
        picks > 0 ? (
            t("chat.elicitation.picks", {count: picks})
        ) : null
    ) : pickOne && !stepCount ? (
        <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> {t("chat.elicitation.keyMove")} · <Kbd>↵</Kbd>{" "}
            {t("chat.elicitation.keyPick")}
        </span>
    ) : step?.kind === "multiline" && !stepper.isMultiStep ? (
        <span className="flex items-center gap-1">
            <ShortcutKeys id="dock.primary" /> {t("chat.elicitation.keySend")}
        </span>
    ) : null
    const footerStart =
        access.kind === "checking" ? (
            <>
                <Spinner size="small" />
                {t("chat.elicitation.accessChecking")}
            </>
        ) : access.kind === "unknown" ? (
            t("chat.elicitation.accessUnknown")
        ) : problemCount > 0 ? (
            <span className="text-destructive">
                {t("chat.elicitation.problems", {count: problemCount})}
            </span>
        ) : back || hint ? (
            <>
                {back}
                {hint}
            </>
        ) : null
    const footerActions: DockAction[] =
        access.kind === "unknown"
            ? [{label: t("chat.elicitation.tryAgain"), variant: "outline", onPress: access.retry}]
            : access.kind === "checking"
              ? actions.map((action) => ({...action, disabled: true}))
              : actions

    // --- body ---
    const error = !allAtOnce && stepper.error ? problemText(stepper.error) : null
    const body = allAtOnce ? (
        <>
            <QuestionMessage text={form.message} />
            <AllQuestions
                steps={steps}
                values={values}
                errors={stepper.errors}
                phone={phone}
                disabled={disabled}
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
                answeredCount={stepper.answeredCount}
                skippedCount={stepper.skippedCount}
                disabled={disabled}
                onEdit={stepper.goTo}
            />
        </>
    ) : step ? (
        <>
            <QuestionMessage text={form.message} />
            <QuestionLabel
                step={step}
                position={stepper.isMultiStep ? stepper.position : undefined}
                clamp={phone}
            />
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
                    errorId={error ? errorId : undefined}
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
                    errorId={error ? errorId : undefined}
                    autoFocus
                    phone={phone}
                    onChange={(value) => setValue(step.name, value)}
                    onSubmit={primary}
                />
            )}
            {error ? (
                <p id={errorId} className="m-0 text-meta text-destructive">
                    {error}
                </p>
            ) : null}
        </>
    ) : null

    return (
        <DockShell
            mark={mark ?? <ChatCircleDots size={16} className="text-foreground" />}
            title={asker}
            badge={lost ? endedTag : badge}
            headerEnd={segment}
            sheet={sheet}
            sheetTitle={asker}
            bodyKey={stepKey}
            bodyMotion={stepCount ? stepper.motion : null}
            footerStart={footerStart}
            actions={footerActions}
            keys={headerSkip ? {primary, dismiss: decline} : {primary}}
            ended={
                lost
                    ? {tag: endedTag, line: t("chat.elicitation.answeredElsewhereLine")}
                    : undefined
            }
            lock={access.kind === "read-only" ? {line: access.line} : undefined}
        >
            <div ref={bodyRef} className="flex flex-col gap-2">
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
