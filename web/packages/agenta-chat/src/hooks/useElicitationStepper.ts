/**
 * The answer state for one docked question form: which step is showing, what has been answered,
 * what blocks the next step, and the auto-advance timer.
 *
 * Deliberately NOT built on antd `Form` / `@rc-component/form`, for three reasons. This package is
 * contract-tested antd-free (tests/unit/package.test.ts) so /m can ship it. The old inline card's
 * two whole-tree `useWatch([])` subscriptions — one in the widget, one in `SchemaForm` — re-rendered
 * everything on every keystroke, which was a named cause of the jitter this redesign exists to fix.
 * And the flat dialect shows one control at a time with one rule set, so the reducer is smaller than
 * the adapter would be.
 *
 * Split from `useElicitationDock` (which owns WHICH call is parked) so the answer logic is testable
 * with `renderHook` and no DOM.
 */
import {useCallback, useEffect, useMemo, useReducer, useRef} from "react"

import {createT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {
    collectStepContent,
    initialStepValues,
    isStepAnswered,
    validateStep,
    type ElicitationForm,
    type ElicitationStep,
} from "@agenta/shared/utils"

/** How long a picked option sits visible before the card advances. */
export const AUTO_ADVANCE_MS = 900

const DRAFT_PREFIX = "agenta:elicitation-draft:"
const DRAFT_DEBOUNCE_MS = 400

/** A question's name, the review screen (`null`), or the first question (`undefined`). */
type Place = string | null | undefined

interface Draft {
    values: Record<string, unknown>
    /** Without this a reload turns a skipped default back into an answer and sends it. */
    skipped?: string[]
    /** Restoring the VALUES but not the place would drop the user back at question one. */
    at: Place
}

const readDraft = (toolCallId: string, steps: ElicitationStep[]): Draft | null => {
    try {
        const raw = window.localStorage?.getItem(DRAFT_PREFIX + toolCallId)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<Draft>
        const values = parsed?.values
        if (typeof values !== "object" || values === null || Array.isArray(values)) return null
        // Tolerate a schema that moved on: keep only keys this form still asks about, and clamp the
        // place. A stale draft should degrade to "some answers survived", never to a crash.
        const names = new Set(steps.map((step) => step.name))
        const kept = Object.fromEntries(Object.entries(values).filter(([name]) => names.has(name)))
        const skipped = Array.isArray(parsed.skipped)
            ? parsed.skipped.filter((name): name is string => names.has(name))
            : []
        // Skips count as content: a draft whose only news is "the user declined these" still has
        // something to restore, and dropping it resurrects the defaults they declined.
        if (Object.keys(kept).length === 0 && !skipped.length) return null
        // An unknown place (including an old index-based draft) restarts at question one.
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
        // Private mode, quota, no storage at all — a lost draft must never break the form.
    }
}

const clearDraft = (toolCallId: string): void => {
    try {
        window.localStorage?.removeItem(DRAFT_PREFIX + toolCallId)
    } catch {
        // as above
    }
}

/**
 * Drop a parked form's saved answers from outside the card — the dock's host-driven dismiss must
 * leave no more behind than the card's own ✕. Call it AFTER the settle write lands: the card
 * unmounts as soon as the dock closes, and its unmount flush would write the draft straight back.
 */
export const discardElicitationDraft = clearDraft

interface State {
    at: Place
    values: Record<string, unknown>
    /** Explicitly skipped, which is not the same as "not answered yet" — it clears any default. */
    skipped: string[]
    error: string | null
    /** Per-question problems from the last `acceptAll`, keyed by question name. The one-screen
     * layout shows each under its question; a change to that question clears its entry. */
    errors: Record<string, string>
    /** The "Picked Blue" line shown while the auto-advance timer runs. The sequence restarts the
     * timer when the same option is picked twice — the label alone would not change. */
    hold: {label: string; seq: number} | null
    /** Highlighted row on an enum/boolean step, for ↑ ↓ ↵. */
    cursor: number
}

type Action =
    | {type: "goTo"; at: Place}
    | {type: "setValue"; name: string; value: unknown}
    | {type: "setCursor"; cursor: number}
    | {
          type: "pick"
          name: string
          value: unknown
          label: string
          cursor: number
          /** Advance now instead of holding — a digit or Enter. */
          immediate: boolean
          next: Place
      }
    | {type: "cancelHold"}
    | {type: "error"; error: string}
    | {type: "errors"; errors: Record<string, string>}
    | {type: "toggle"; name: string; option: string}
    | {type: "skip"; name: string}
    | {type: "restore"; values: Record<string, unknown>; skipped: string[]; at: Place}

const withoutError = (errors: Record<string, string>, name: string): Record<string, string> => {
    if (!Object.hasOwn(errors, name)) return errors
    const next = {...errors}
    delete next[name]
    return next
}

const reducer = (state: State, action: Action): State => {
    switch (action.type) {
        case "goTo":
            return {...state, at: action.at, error: null, hold: null, cursor: 0}
        case "setValue":
            return {
                ...state,
                values: {...state.values, [action.name]: action.value},
                skipped: state.skipped.filter((name) => name !== action.name),
                error: null,
                errors: withoutError(state.errors, action.name),
                hold: null,
            }
        case "setCursor":
            return {...state, cursor: action.cursor, hold: null}
        // ONE action, not a setValue + hold pair: the hold's sequence is what restarts the
        // auto-advance timer, and a separate setValue in between nulls it and freezes the seq at 1.
        case "pick": {
            const picked = {
                ...state,
                values: {...state.values, [action.name]: action.value},
                skipped: state.skipped.filter((name) => name !== action.name),
                cursor: action.cursor,
                error: null,
                errors: withoutError(state.errors, action.name),
            }
            if (action.immediate) return {...picked, at: action.next, hold: null, cursor: 0}
            return {...picked, hold: {label: action.label, seq: (state.hold?.seq ?? 0) + 1}}
        }
        // Multi-select never auto-advances: you are still picking, and moving on mid-selection
        // would be exactly the bug the single-select hold exists to avoid.
        case "toggle": {
            const current = Array.isArray(state.values[action.name])
                ? (state.values[action.name] as string[])
                : []
            const next = current.includes(action.option)
                ? current.filter((item) => item !== action.option)
                : [...current, action.option]
            return {
                ...state,
                values: {...state.values, [action.name]: next},
                skipped: state.skipped.filter((name) => name !== action.name),
                error: null,
                errors: withoutError(state.errors, action.name),
                hold: null,
            }
        }
        case "cancelHold":
            return state.hold === null ? state : {...state, hold: null}
        case "error":
            return {...state, error: action.error, hold: null}
        case "errors":
            return {...state, errors: action.errors, hold: null}
        case "skip": {
            const values = {...state.values}
            delete values[action.name]
            return {
                ...state,
                values,
                skipped: state.skipped.includes(action.name)
                    ? state.skipped
                    : [...state.skipped, action.name],
                error: null,
                errors: withoutError(state.errors, action.name),
                hold: null,
            }
        }
        case "restore":
            return {
                ...state,
                values: {...state.values, ...action.values},
                skipped: action.skipped,
                at: action.at,
            }
        default:
            return state
    }
}

export interface ElicitationStepperState {
    steps: ElicitationStep[]
    /** The showing step, or null on the review screen. */
    step: ElicitationStep | null
    index: number
    /** 1-based, for the `3/5` counter. Clamped so the review screen reads `5/5`. */
    position: number
    total: number
    isReview: boolean
    /**
     * Whether a review screen exists at all. A one-question form goes straight to `Send answers` —
     * a summary of a single answer is noise.
     */
    hasReview: boolean
    /**
     * Whether the form is a sequence at all. A single question has nothing to step through, so the
     * card drops the counter, the nav arrows, the progress rail and the question number.
     */
    isMultiStep: boolean
    /**
     * Whether `pick` settles the form on the spot. True only for a one-question form whose answer
     * is one row: there is nothing after the pick to step to, so a Send press would only restate
     * it. Multi-selects, free text and every multi-question form keep explicit submission.
     */
    submitsOnPick: boolean
    values: Record<string, unknown>
    error: string | null
    /** Per-question problems from the last `acceptAll`, keyed by question name. */
    errors: Record<string, string>
    hold: string | null
    cursor: number
    canGoBack: boolean
    canGoForward: boolean
    answeredCount: number
    skippedCount: number
    /** `Next` / `Review` / `Send answers`, matching where the user is. */
    primaryLabel: string
    /** Answered values keyed by property name — what `accept` sends. */
    content: Record<string, unknown>
    /** Is this step answered? Drives the progress segments. */
    isAnswered: (step: ElicitationStep) => boolean
    setValue: (name: string, value: unknown) => void
    setCursor: (cursor: number) => void
    moveCursor: (delta: number, rowCount: number) => void
    /**
     * Set a value and move on. `immediate` advances now (a digit or Enter — the user meant it and a
     * pause fights fast entry); otherwise the card holds ~900ms showing what it recorded, which is
     * the affordance a misclick needs. On a `submitsOnPick` form the pick completes at once
     * instead, whatever `immediate` says.
     */
    pick: (name: string, value: unknown, label: string, cursor: number, immediate?: boolean) => void
    /** Add or remove one option on a multi-select. Never advances. */
    toggle: (name: string, option: string) => void
    cancelHold: () => void
    goTo: (index: number) => void
    back: () => void
    forward: () => void
    /** Validate and advance, or complete on the last screen. */
    primary: () => void
    /**
     * The one-screen layout's Accept: validate every question that is not skipped and send all
     * answers, or record the problems in `errors`. Returns the first failing question's name, or
     * null when the answers were sent.
     */
    acceptAll: () => string | null
    skip: () => void
    /** Drop the saved draft. `send` drops it itself; the dock calls this on every other settle. */
    discardDraft: () => void
}

const tNow = createT(chatElicitationCatalog)

/** `Next` until the last question, `Review` into the summary, `Send answers` to settle. */
const primaryLabelFor = ({
    index,
    lastIndex,
    hasReview,
    total,
}: {
    index: number
    lastIndex: number
    hasReview: boolean
    total: number
}): string => {
    if (index >= lastIndex) return tNow("chat.elicitation.sendAnswers")
    if (hasReview && index === total - 1) return tNow("chat.elicitation.review")
    return tNow("chat.elicitation.next")
}

export interface UseElicitationStepperArgs {
    form: ElicitationForm
    /** Draft key, and the identity that resets the whole machine when the agent asks again. */
    toolCallId: string
    /** Called by `primary()` on the last screen, with the answered values. */
    onComplete: (content: Record<string, unknown>) => void
}

export const useElicitationStepper = ({
    form,
    toolCallId,
    onComplete,
}: UseElicitationStepperArgs): ElicitationStepperState => {
    const {steps} = form
    const total = steps.length
    // A single question is not a sequence: nothing to step through, and nothing to compare.
    const isMultiStep = total > 1
    // A review screen is worth a step of its own only when there is something to compare.
    const hasReview = isMultiStep
    const lastIndex = hasReview ? total : Math.max(total - 1, 0)
    // One question, one row as the answer: the pick IS the submission.
    const submitsOnPick =
        !isMultiStep && (steps[0]?.kind === "enum" || steps[0]?.kind === "boolean")

    // Defaults prefill; they never skip the user past a question.
    const [state, dispatch] = useReducer(reducer, steps, (initial) => ({
        at: undefined,
        values: initialStepValues(initial),
        skipped: [],
        error: null,
        errors: {},
        hold: null,
        cursor: 0,
    }))

    const index =
        state.at === undefined
            ? 0
            : state.at === null
              ? lastIndex
              : Math.max(
                    0,
                    steps.findIndex((s) => s.name === state.at),
                )
    const placeAt = useCallback(
        (target: number): Place => {
            const clamped = Math.max(0, Math.min(target, lastIndex))
            return clamped >= total ? null : (steps[clamped]?.name ?? null)
        },
        [steps, total, lastIndex],
    )
    // Read by the `pick` callback and the hold timer, which must stay identity-stable across steps.
    const nextPlaceRef = useRef<Place>(undefined)
    nextPlaceRef.current = placeAt(index + 1)

    // Restore once per parked call. Values merge OVER the schema defaults: what the user typed wins.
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
            })
    }, [toolCallId, steps])

    // Debounced, not per keystroke: a synchronous JSON.stringify + setItem on every character was a
    // named cause of the jitter. Flushed eagerly on unmount so a reload never loses the last word.
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const pendingRef = useRef<Draft | null>(null)
    const flushDraft = useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current)
            timerRef.current = null
        }
        if (pendingRef.current) {
            writeDraft(toolCallId, pendingRef.current)
            pendingRef.current = null
        }
    }, [toolCallId])

    const discardDraft = useCallback(() => {
        pendingRef.current = null
        if (timerRef.current) clearTimeout(timerRef.current)
        clearDraft(toolCallId)
    }, [toolCallId])

    // A one-question pick changes state in the handler that sends it; that render must not re-save.
    const skipNextSaveRef = useRef(false)
    useEffect(() => {
        if (skipNextSaveRef.current) {
            skipNextSaveRef.current = false
            return undefined
        }
        pendingRef.current = {values: state.values, skipped: state.skipped, at: state.at}
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(flushDraft, DRAFT_DEBOUNCE_MS)
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current)
        }
    }, [state.values, state.skipped, state.at, flushDraft])

    useEffect(() => flushDraft, [flushDraft])

    // Auto-advance. Any interaction that dispatches `cancelHold` clears `state.hold`, which tears
    // this effect down before it fires — the hold IS the timer, so there is no second source of truth.
    useEffect(() => {
        if (state.hold === null) return undefined
        const timer = setTimeout(
            () => dispatch({type: "goTo", at: nextPlaceRef.current}),
            AUTO_ADVANCE_MS,
        )
        return () => clearTimeout(timer)
    }, [state.hold?.seq])

    const isReview = hasReview && index >= total
    const step = isReview ? null : (steps[index] ?? null)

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
        (target: number) => dispatch({type: "goTo", at: placeAt(target)}),
        [placeAt],
    )

    // Not in an effect: the host can unmount the card before this render's effects run.
    const send = useCallback(
        (answers: Record<string, unknown>) => {
            discardDraft()
            onComplete(answers)
        },
        [discardDraft, onComplete],
    )

    const primary = useCallback(() => {
        // A skipped step is not an empty answer, it is a declined one: validating it again traps a
        // one-question required form, whose skip has no next step to move to.
        if (step && !state.skipped.includes(step.name)) {
            const blocked = validateStep(step, state.values[step.name])
            if (blocked) {
                dispatch({type: "error", error: blocked})
                return
            }
        }
        if (index >= lastIndex) {
            send(content)
            return
        }
        goTo(index + 1)
    }, [step, state.skipped, state.values, index, lastIndex, send, content, goTo])

    const acceptAll = useCallback((): string | null => {
        const errors: Record<string, string> = {}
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
        send(content)
        return null
    }, [steps, state.skipped, state.values, send, content])

    const skip = useCallback(() => {
        if (step) dispatch({type: "skip", name: step.name})
        goTo(index + 1)
    }, [step, index, goTo])

    const answeredCount = steps.filter(isAnswered).length

    return {
        steps,
        step,
        index,
        position: Math.min(index + 1, Math.max(total, 1)),
        total,
        isReview,
        hasReview,
        isMultiStep,
        submitsOnPick,
        values: state.values,
        error: state.error,
        errors: state.errors,
        hold: state.hold?.label ?? null,
        cursor: state.cursor,
        canGoBack: index > 0,
        canGoForward: index < lastIndex,
        answeredCount,
        skippedCount: steps.length - answeredCount,
        primaryLabel: primaryLabelFor({index, lastIndex, hasReview, total}),
        content,
        isAnswered,
        setValue: useCallback(
            (name: string, value: unknown) => dispatch({type: "setValue", name, value}),
            [],
        ),
        setCursor: useCallback((cursor: number) => dispatch({type: "setCursor", cursor}), []),
        moveCursor: useCallback(
            (delta: number, rowCount: number) => {
                if (rowCount <= 0) return
                const next = (state.cursor + delta + rowCount) % rowCount
                dispatch({type: "setCursor", cursor: next})
            },
            [state.cursor],
        ),
        pick: useCallback(
            (name: string, value: unknown, label: string, cursor: number, immediate = false) => {
                dispatch({
                    type: "pick",
                    name,
                    value,
                    label,
                    cursor,
                    immediate: immediate || submitsOnPick,
                    next: nextPlaceRef.current,
                })
                // Built from the pick itself, not from `content`: that memo still holds the value
                // from before this dispatch. A one-step form has no other answers to carry.
                if (submitsOnPick) {
                    skipNextSaveRef.current = true
                    send(collectStepContent(steps, {[name]: value}))
                }
            },
            [submitsOnPick, steps, send],
        ),
        toggle: useCallback(
            (name: string, option: string) => dispatch({type: "toggle", name, option}),
            [],
        ),
        cancelHold: useCallback(() => dispatch({type: "cancelHold"}), []),
        goTo,
        back: useCallback(() => goTo(index - 1), [goTo, index]),
        forward: useCallback(() => goTo(index + 1), [goTo, index]),
        primary,
        acceptAll,
        skip,
        discardDraft,
    }
}
