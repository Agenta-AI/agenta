/**
 * The answer state for one question form: which question shows, what is answered or skipped, what
 * blocks the next step, and which way the last move went (for the Next and Back motion).
 *
 * Not built on a form library: this package is antd-free (tests/unit/package.test.ts), and a
 * whole-tree watch re-rendered every control on every keystroke.
 */
import {useCallback, useEffect, useMemo, useReducer, useRef} from "react"

import {
    collectStepContent,
    initialStepValues,
    isStepAnswered,
    validateStep,
    type ElicitationForm,
    type ElicitationStep,
    type ElicitationStepProblem,
} from "@agenta/shared/utils"

import {selectedRowFor, selectedRowsFor} from "../components/elicitation/options"

const DRAFT_PREFIX = "agenta:elicitation-draft:"
const DRAFT_DEBOUNCE_MS = 400

/** A question's name, the review screen (`null`), or the first question (`undefined`). */
type Place = string | null | undefined

interface Draft {
    values: Record<string, unknown>
    /** Without this a reload turns a skipped default back into an answer and sends it. */
    skipped?: string[]
    at: Place
}

const readDraft = (toolCallId: string, steps: ElicitationStep[]): Draft | null => {
    try {
        const raw = window.localStorage?.getItem(DRAFT_PREFIX + toolCallId)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<Draft>
        const values = parsed?.values
        if (typeof values !== "object" || values === null || Array.isArray(values)) return null
        // Keep only what this form still asks about: a stale draft degrades, it never crashes.
        const names = new Set(steps.map((step) => step.name))
        const kept = Object.fromEntries(Object.entries(values).filter(([name]) => names.has(name)))
        const skipped = Array.isArray(parsed.skipped)
            ? parsed.skipped.filter((name): name is string => names.has(name))
            : []
        if (Object.keys(kept).length === 0 && !skipped.length) return null
        const at =
            typeof parsed.at === "string" && names.has(parsed.at)
                ? parsed.at
                : parsed.at === null && steps.length > 1
                  ? null
                  : undefined
        return {values: kept, skipped, at}
    } catch {
        return null
    }
}

const writeDraft = (toolCallId: string, draft: Draft): void => {
    try {
        window.localStorage?.setItem(DRAFT_PREFIX + toolCallId, JSON.stringify(draft))
    } catch {
        // Private mode, quota, no storage: a lost draft must never break the form.
    }
}

/** Drops a form's saved answers. The host's dismiss calls it once its write lands. */
export const discardElicitationDraft = (toolCallId: string): void => {
    try {
        window.localStorage?.removeItem(DRAFT_PREFIX + toolCallId)
    } catch {
        // as above
    }
}

export type StepMotion = "next" | "back" | null

interface State {
    at: Place
    motion: StepMotion
    values: Record<string, unknown>
    /** Skipped, which is not "not answered yet": it clears a default. */
    skipped: string[]
    /** The problem with the question that shows (one at a time). */
    error: ElicitationStepProblem | null
    /** Problems from the last `acceptAll`, by question name (all at once). */
    errors: Record<string, ElicitationStepProblem>
    /** The keyboard cursor in an option list or the review list; null until it moves. */
    cursor: number | null
    /** The furthest place reached, as an index; › moves forward only up to it. */
    furthest: number
}

type Action =
    | {type: "goTo"; at: Place; motion: StepMotion; reach: number}
    | {type: "setValue"; name: string; value: unknown}
    | {type: "pick"; name: string; value: unknown; next: Place; reach: number}
    | {type: "toggle"; name: string; option: string}
    | {type: "skip"; name: string; next: Place; reach: number}
    | {type: "setCursor"; cursor: number}
    | {type: "error"; error: ElicitationStepProblem}
    | {type: "errors"; errors: Record<string, ElicitationStepProblem>}
    | {type: "clearErrors"}
    | {
          type: "restore"
          values: Record<string, unknown>
          skipped: string[]
          at: Place
          reach: number
      }

const without = <V>(record: Record<string, V>, name: string): Record<string, V> => {
    if (!Object.hasOwn(record, name)) return record
    const next = {...record}
    delete next[name]
    return next
}

const answered = (state: State, name: string, value: unknown): State => ({
    ...state,
    values: {...state.values, [name]: value},
    skipped: state.skipped.filter((item) => item !== name),
    error: null,
    errors: without(state.errors, name),
})

const reducer = (state: State, action: Action): State => {
    switch (action.type) {
        case "goTo":
            return {
                ...state,
                at: action.at,
                motion: action.motion,
                error: null,
                cursor: null,
                furthest: Math.max(state.furthest, action.reach),
            }
        case "setValue":
            return answered(state, action.name, action.value)
        case "pick":
            return {
                ...answered(state, action.name, action.value),
                at: action.next,
                motion: "next",
                cursor: null,
                furthest: Math.max(state.furthest, action.reach),
            }
        case "toggle": {
            const current = Array.isArray(state.values[action.name])
                ? (state.values[action.name] as string[])
                : []
            const next = current.includes(action.option)
                ? current.filter((item) => item !== action.option)
                : [...current, action.option]
            return answered(state, action.name, next)
        }
        case "skip":
            return {
                ...state,
                values: without(state.values, action.name),
                skipped: state.skipped.includes(action.name)
                    ? state.skipped
                    : [...state.skipped, action.name],
                errors: without(state.errors, action.name),
                error: null,
                at: action.next,
                motion: "next",
                cursor: null,
                furthest: Math.max(state.furthest, action.reach),
            }
        case "setCursor":
            return {...state, cursor: action.cursor}
        case "error":
            return {...state, error: action.error}
        case "errors":
            return {...state, errors: action.errors}
        case "clearErrors":
            return {...state, error: null, errors: {}}
        case "restore":
            return {
                ...state,
                values: {...state.values, ...action.values},
                skipped: action.skipped,
                at: action.at,
                furthest: Math.max(state.furthest, action.reach),
            }
        default:
            return state
    }
}

export interface ElicitationStepper {
    steps: ElicitationStep[]
    /** The question that shows, or null on the review screen. */
    step: ElicitationStep | null
    index: number
    /** 1-based, for the pager "2 of 4". */
    position: number
    total: number
    isReview: boolean
    isMultiStep: boolean
    /** One question whose answer is one row: a pick is the answer. */
    submitsOnPick: boolean
    /** The question that shows is the last one; the next step is the review. */
    isLastQuestion: boolean
    motion: StepMotion
    values: Record<string, unknown>
    error: ElicitationStepProblem | null
    errors: Record<string, ElicitationStepProblem>
    cursor: number
    canGoBack: boolean
    /** The next place was reached before, so › can go to it without answering again. */
    canGoForward: boolean
    answeredCount: number
    skippedCount: number
    isAnswered: (step: ElicitationStep) => boolean
    setValue: (name: string, value: unknown) => void
    setCursor: (cursor: number) => void
    /** Sets a pick-one answer and moves on at once; on a `submitsOnPick` form it sends. */
    pick: (name: string, value: unknown) => void
    toggle: (name: string, option: string) => void
    goTo: (index: number) => void
    back: () => void
    /** Checks the question that shows, then goes to the next place already reached. */
    forward: () => void
    /** Checks the question that shows, then moves on, or sends from the last screen. */
    primary: () => void
    /** Checks every question that is not skipped and sends, or returns the first failing name. */
    acceptAll: () => string | null
    /** Skips the question that shows and moves on. */
    skip: () => void
    /** Skips one question by name and stays in place: the all-at-once form's Skip. */
    skipQuestion: (name: string) => void
    /** Whether the question was skipped and not answered since. */
    isSkipped: (name: string) => boolean
    clearErrors: () => void
    /** Drops the saved draft for good; call it once the answer landed. */
    discardDraft: () => void
}

export interface UseElicitationStepperArgs {
    form: ElicitationForm
    /** The draft key. */
    toolCallId: string
    /** Called with the answered values when the form is sent. */
    onComplete: (content: Record<string, unknown>) => void
}

export const useElicitationStepper = ({
    form,
    toolCallId,
    onComplete,
}: UseElicitationStepperArgs): ElicitationStepper => {
    const {steps} = form
    const total = steps.length
    const isMultiStep = total > 1
    // A review screen follows the last question of a form with several.
    const lastIndex = isMultiStep ? total : Math.max(total - 1, 0)
    const submitsOnPick =
        !isMultiStep && (steps[0]?.kind === "enum" || steps[0]?.kind === "boolean")

    const [state, dispatch] = useReducer(reducer, steps, (initial) => ({
        at: undefined,
        motion: null,
        values: initialStepValues(initial),
        skipped: [],
        error: null,
        errors: {},
        cursor: null,
        furthest: 0,
    }))

    const indexOf = useCallback(
        (at: Place | undefined) =>
            at === undefined
                ? 0
                : at === null
                  ? lastIndex
                  : Math.max(
                        0,
                        steps.findIndex((s) => s.name === at),
                    ),
        [steps, lastIndex],
    )
    const index = indexOf(state.at)
    const placeAt = useCallback(
        (target: number): Place => {
            const clamped = Math.max(0, Math.min(target, lastIndex))
            return clamped >= total ? null : (steps[clamped]?.name ?? null)
        },
        [steps, total, lastIndex],
    )

    // Restore once per call. Saved values win over the schema defaults.
    const restoredRef = useRef<string | null>(null)
    useEffect(() => {
        if (restoredRef.current === toolCallId) return
        restoredRef.current = toolCallId
        const draft = readDraft(toolCallId, steps)
        if (draft)
            dispatch({
                type: "restore",
                values: draft.values,
                skipped: draft.skipped ?? [],
                at: draft.at,
                reach: indexOf(draft.at),
            })
    }, [toolCallId, steps, indexOf])

    // Debounced, and flushed on unmount so a reload keeps the last word.
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const pendingRef = useRef<Draft | null>(null)
    const discardedRef = useRef(false)
    const flushDraft = useCallback(() => {
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = null
        if (pendingRef.current && !discardedRef.current) writeDraft(toolCallId, pendingRef.current)
        pendingRef.current = null
    }, [toolCallId])

    const discardDraft = useCallback(() => {
        discardedRef.current = true
        pendingRef.current = null
        if (timerRef.current) clearTimeout(timerRef.current)
        discardElicitationDraft(toolCallId)
    }, [toolCallId])

    useEffect(() => {
        if (discardedRef.current) return undefined
        pendingRef.current = {values: state.values, skipped: state.skipped, at: state.at}
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(flushDraft, DRAFT_DEBOUNCE_MS)
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current)
        }
    }, [state.values, state.skipped, state.at, flushDraft])

    useEffect(() => flushDraft, [flushDraft])

    const isReview = isMultiStep && index >= total
    const step = isReview ? null : (steps[index] ?? null)
    const value = step ? state.values[step.name] : undefined
    // Until the cursor moves it rests on the picked row, or on the first row.
    const pickedRow = Math.max(
        0,
        [...selectedRowsFor(step, value)][0] ?? selectedRowFor(step, value),
    )

    const isAnswered = useCallback(
        (candidate: ElicitationStep) =>
            !state.skipped.includes(candidate.name) &&
            isStepAnswered(candidate, state.values[candidate.name]),
        [state.skipped, state.values],
    )

    const content = useMemo(
        () =>
            collectStepContent(
                steps.filter((candidate) => !state.skipped.includes(candidate.name)),
                state.values,
            ),
        [steps, state.skipped, state.values],
    )

    const goTo = useCallback(
        (target: number) =>
            dispatch({
                type: "goTo",
                at: placeAt(target),
                motion: target < index ? "back" : target > index ? "next" : null,
                reach: Math.min(Math.max(target, 0), lastIndex),
            }),
        [placeAt, index, lastIndex],
    )

    // A skipped question is declined, not empty: checking it again would trap it.
    const blocks = useCallback((): boolean => {
        if (!step || state.skipped.includes(step.name)) return false
        const blocked = validateStep(step, state.values[step.name])
        if (blocked) dispatch({type: "error", error: blocked})
        return blocked !== null
    }, [step, state.skipped, state.values])

    const canGoForward = index < lastIndex && index < state.furthest
    const forward = useCallback(() => {
        if (canGoForward && !blocks()) goTo(index + 1)
    }, [canGoForward, blocks, goTo, index])

    const primary = useCallback(() => {
        if (blocks()) return
        if (index >= lastIndex) {
            onComplete(content)
            return
        }
        goTo(index + 1)
    }, [blocks, index, lastIndex, onComplete, content, goTo])

    const acceptAll = useCallback((): string | null => {
        const errors: Record<string, ElicitationStepProblem> = {}
        for (const candidate of steps) {
            if (state.skipped.includes(candidate.name)) continue
            const blocked = validateStep(candidate, state.values[candidate.name])
            if (blocked) errors[candidate.name] = blocked
        }
        const failing = steps.find((candidate) => Object.hasOwn(errors, candidate.name))
        if (failing) {
            dispatch({type: "errors", errors})
            return failing.name
        }
        onComplete(content)
        return null
    }, [steps, state.skipped, state.values, onComplete, content])

    const pick = useCallback(
        (name: string, value: unknown) => {
            if (submitsOnPick) {
                dispatch({type: "setValue", name, value})
                // From the pick itself: `content` still holds the value from before it.
                onComplete(collectStepContent(steps, {[name]: value}))
                return
            }
            dispatch({
                type: "pick",
                name,
                value,
                next: placeAt(index + 1),
                reach: Math.min(index + 1, lastIndex),
            })
        },
        [submitsOnPick, onComplete, steps, placeAt, index, lastIndex],
    )

    const skip = useCallback(() => {
        if (step)
            dispatch({
                type: "skip",
                name: step.name,
                next: placeAt(index + 1),
                reach: Math.min(index + 1, lastIndex),
            })
    }, [step, placeAt, index, lastIndex])

    const skipQuestion = useCallback(
        (name: string) => dispatch({type: "skip", name, next: placeAt(index), reach: index}),
        [placeAt, index],
    )
    const isSkipped = useCallback((name: string) => state.skipped.includes(name), [state.skipped])

    const answeredCount = steps.filter(isAnswered).length

    return {
        steps,
        step,
        index,
        position: Math.min(index + 1, Math.max(total, 1)),
        total,
        isReview,
        isMultiStep,
        submitsOnPick,
        isLastQuestion: isMultiStep && index === total - 1,
        motion: state.motion,
        values: state.values,
        error: state.error,
        errors: state.errors,
        cursor: state.cursor ?? pickedRow,
        canGoBack: index > 0,
        canGoForward,
        answeredCount,
        skippedCount: steps.length - answeredCount,
        isAnswered,
        setValue: useCallback(
            (name: string, value: unknown) => dispatch({type: "setValue", name, value}),
            [],
        ),
        setCursor: useCallback((cursor: number) => dispatch({type: "setCursor", cursor}), []),
        pick,
        toggle: useCallback(
            (name: string, option: string) => dispatch({type: "toggle", name, option}),
            [],
        ),
        goTo,
        back: useCallback(() => goTo(index - 1), [goTo, index]),
        forward,
        primary,
        acceptAll,
        skip,
        skipQuestion,
        isSkipped,
        clearErrors: useCallback(() => dispatch({type: "clearErrors"}), []),
        discardDraft,
    }
}
