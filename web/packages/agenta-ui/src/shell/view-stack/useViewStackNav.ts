import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"
import {flushSync} from "react-dom"

import {
    usePaneAnnounce,
    usePaneToast,
    type LeaveAnswer,
    type LeaveProblem,
    type LeaveQuestion,
} from "../pane"

import type {ViewHeader, ViewTitle} from "./context"
import {eraseView} from "./eraseView"
import type {ViewDef, ViewForm, ViewInnerStep, ViewSaveResult, ViewStack, ViewTarget} from "./types"
import type {ViewDirection} from "./ViewStep"

export interface ViewEntry {
    /** Unique per open; a new key remounts the view, which drops its local form. */
    key: number
    view: ViewDef<unknown>
    params: unknown
    target: ViewTarget
    /** What had focus when the view opened; it gets focus back when the view leaves. */
    returnFocus: HTMLElement | null
    /** Gets what the view hands back with `nav.finish`. */
    onResult?: (result: unknown) => void
}

export type EntryMap<T> = Record<number, T>

/** The longest path: repair a server, its permissions, reconnect, new secret. */
export const MAX_DEPTH = 4

/** The view that is asked about, by key: the words come from what it reports now. */
interface PendingQuestion {
    key: number
    /** The text of the Save that did not work. */
    saveFailed: string | null
    resolve: (answer: LeaveAnswer) => void
}

/** Whether leaving `entry` can lose edits; an "immediate" view has written its edits already. */
const hasUnsavedEdits = (
    entry: Pick<ViewEntry, "key" | "view">,
    forms: Record<number, ViewForm>,
): boolean => entry.view.apply === "on_save" && Boolean(forms[entry.key]?.dirty)

// Unique per open across hosts, so a reopened view mounts fresh. Never stored.
let lastEntryKey = 0
const newEntry = <P, R>(
    view: ViewDef<P, R>,
    params: P,
    target: ViewTarget,
    returnFocus: HTMLElement | null,
): ViewEntry => ({
    key: ++lastEntryKey,
    view: eraseView(view),
    params,
    target,
    returnFocus,
})
/** What opens a view: the focused element, or the trigger of the menu that holds it. */
const focusedElement = (): HTMLElement | null => {
    if (typeof document === "undefined") return null
    const active = document.activeElement as HTMLElement | null
    const triggerId = active?.closest?.('[role="menu"]')?.getAttribute("aria-labelledby")
    return (triggerId && document.getElementById(triggerId)) || active
}
/** The same view under a new key: it mounts again from the saved data, with no local edits. */
const remount = (entry: ViewEntry): ViewEntry => ({...entry, key: ++lastEntryKey})

const remountSettled = (entries: readonly ViewEntry[], settled: ReadonlySet<number>) =>
    entries.map((entry) => (settled.has(entry.key) ? remount(entry) : entry))

/** A child with its own form needs clean views under it. A picker ("immediate") does not. */
const needsCleanParents = (child: Pick<ViewDef<unknown>, "apply" | "keepsParents">) =>
    child.apply === "on_save" && !child.keepsParents

/** The open views of one stack, what each of them reports, and every guarded move between them. */
export const useViewStackNav = () => {
    const t = useT(viewStackCatalog, commonCatalog, paneCatalog)
    const {show: showToast, dismiss: dismissToast} = usePaneToast()
    const announce = usePaneAnnounce()
    const [entries, setEntries] = useState<ViewEntry[]>([])
    const [forms, setForms] = useState<EntryMap<ViewForm>>({})
    const [steps, setSteps] = useState<EntryMap<ViewInnerStep>>({})
    const [titles, setTitles] = useState<EntryMap<ViewTitle | null>>({})
    const [headers, setHeaders] = useState<EntryMap<ViewHeader>>({})
    const [saving, setSaving] = useState(false)
    const [pending, setPending] = useState<PendingQuestion | null>(null)
    const pendingRef = useRef(pending)
    pendingRef.current = pending
    // Each view that asks gets a dialog of its own, so the focus starts on "Keep editing" again.
    const [asking, setAsking] = useState(0)
    // Which way the last navigation went: the view that shows enters from that side.
    const [direction, setDirection] = useState<ViewDirection>("forward")

    // Refs mirror the state for the async actions, which must read the latest values.
    const entriesRef = useRef(entries)
    entriesRef.current = entries
    const formsRef = useRef(forms)
    formsRef.current = forms
    const stepsRef = useRef(steps)
    stepsRef.current = steps
    const titlesRef = useRef(titles)
    titlesRef.current = titles
    const savingRef = useRef<Promise<ViewSaveResult> | null>(null)
    // One guarded navigation at a time, from its first wait to its stack update.
    const navigatingRef = useRef(false)
    // A view that left by itself during a save or a question: it leaves once that ends.
    const deferredCancelRef = useRef<number | null>(null)
    // The view whose failed Save has a toast; the toast goes with the failure or with the view.
    const failedRef = useRef<{key: number; toast: string} | null>(null)
    const clearFailure = useCallback(() => {
        if (failedRef.current) dismissToast(failedRef.current.toast)
        failedRef.current = null
    }, [dismissToast])
    useEffect(() => clearFailure, [clearFailure])
    // Set when the top view leaves: where focus goes once the view below shows.
    const pendingFocusRef = useRef<HTMLElement | null | undefined>(undefined)

    /** Navigation waits for a save in flight to resolve. */
    const waitForSave = useCallback(async () => {
        while (savingRef.current) await savingRef.current
    }, [])

    /** One save at a time; a second call resolves false. */
    const runSave = useCallback(
        async (entryKey: number): Promise<ViewSaveResult> => {
            const form = formsRef.current[entryKey]
            if (!form || savingRef.current) return false
            const run = (async () => {
                try {
                    return await form.save()
                } catch {
                    return false
                }
            })()
            savingRef.current = run
            setSaving(true)
            announce(t("ui.pane.saving"))
            const result = await run
            savingRef.current = null
            setSaving(false)
            announce("")
            if (result !== false) clearFailure()
            return result
        },
        [announce, clearFailure, t],
    )

    const ask = useCallback(
        (key: number, saveFailed: string | null) =>
            new Promise<LeaveAnswer>((resolve) => {
                setPending({
                    key,
                    saveFailed,
                    resolve: (answer) => {
                        // The dialog stays while its Save runs.
                        if (answer !== "save") setPending(null)
                        resolve(answer)
                    },
                })
            }),
        [],
    )

    const leaveQuestion = (
        {saveFailed, resolve}: PendingQuestion,
        form: ViewForm | undefined,
        name: string | null | undefined,
    ): LeaveQuestion & Pick<PendingQuestion, "resolve"> => {
        // While its Save runs the form may block itself; the question stays as it was asked.
        const blocked = saving ? null : (form?.blocked ?? null)
        const problem: LeaveProblem | undefined = saveFailed
            ? {kind: "save-failed", text: saveFailed}
            : blocked === null
              ? undefined
              : {kind: "invalid", reason: blocked}
        return {
            title: form?.leaveTitle,
            description:
                form?.leaveDescription ?? (name ? t("ui.viewStack.leaveLoses", {name}) : undefined),
            saveLabel: form?.saveLabel,
            offer: form?.leaveCanSave === false ? "discard-only" : "save",
            problem,
            resolve,
        }
    }

    /** Set the whole stack. Forms and titles of views that leave go with them. */
    const setStack = useCallback(
        (next: ViewEntry[]) => {
            const kept = new Set(next.map((entry) => entry.key))
            const keep = <T>(prev: EntryMap<T>) => {
                const out: EntryMap<T> = {}
                for (const [key, value] of Object.entries(prev)) {
                    if (kept.has(Number(key))) out[Number(key)] = value
                }
                return out
            }
            setForms(keep)
            setSteps(keep)
            setTitles(keep)
            setHeaders(keep)
            const prev = entriesRef.current
            // Going back: focus returns to the opener of the lowest view that leaves.
            const goingBack =
                next.length < prev.length && next.every((entry, index) => entry === prev[index])
            if (goingBack) pendingFocusRef.current = prev[next.length].returnFocus
            setDirection(goingBack ? "back" : "forward")
            entriesRef.current = next
            setEntries(next)
            if (failedRef.current && !kept.has(failedRef.current.key)) clearFailure()
        },
        [clearFailure],
    )

    const saveRef = useRef<(entryKey: number) => Promise<void>>(async () => undefined)
    /** The toast of a Save that did not work; returns its text. */
    const showFailure = useCallback(
        (entryKey: number) => {
            const text = formsRef.current[entryKey]?.saveErrorText ?? t("ui.viewStack.saveFailed")
            failedRef.current = {
                key: entryKey,
                toast: showToast({
                    id: `view-save-${entryKey}`,
                    kind: "error",
                    text,
                    action: {
                        label: t("common.retry"),
                        onSelect: () => {
                            const question = pendingRef.current
                            // While the question of this view is open, Retry is its Save.
                            if (question?.key === entryKey) question.resolve("save")
                            else void saveRef.current(entryKey)
                        },
                    },
                    pinned: true,
                }),
            }
            return text
        },
        [showToast, t],
    )

    /** Settles the edits of one view. False: the person kept editing. */
    const settleView = useCallback(
        async (key: number): Promise<boolean> => {
            setAsking(key)
            let saveFailed: string | null = null
            for (;;) {
                // Defensive: the navigation lock keeps the view in place while the dialog asks.
                if (!formsRef.current[key]) return true
                const answer = await ask(key, saveFailed)
                if (answer === "keep") return false
                if (answer === "discard") return true
                const result = await runSave(key)
                if (result === false) {
                    saveFailed = showFailure(key)
                    continue
                }
                setPending(null)
                // A step of the form worked: the person stays on it, as with "Keep editing".
                return result === true
            }
        },
        [ask, runSave, showFailure],
    )

    /** Asks for every dirty form of `scope`, from the top down. False: stop. Else the settled keys. */
    const settle = useCallback(
        async (scope: readonly ViewEntry[]): Promise<ReadonlySet<number> | false> => {
            const settled = new Set<number>()
            let above: number | null = null
            for (const {key, view} of [...scope].reverse()) {
                // Read here: the result of the child above can have changed this form.
                if (!hasUnsavedEdits({key, view}, formsRef.current)) continue
                if (above !== null) {
                    const left = entriesRef.current.findIndex((each) => each.key === above)
                    setStack(entriesRef.current.slice(0, left))
                }
                if (!(await settleView(key))) return false
                settled.add(key)
                above = key
            }
            return settled
        },
        [settleView, setStack],
    )

    /** Run a cancel that arrived while a save ran or the dialog asked, if its view is still on top. */
    const flushDeferredCancel = useCallback(() => {
        const key = deferredCancelRef.current
        deferredCancelRef.current = null
        const current = entriesRef.current
        if (key !== null && current.at(-1)?.key === key) setStack(current.slice(0, -1))
    }, [setStack])

    /** One guarded navigation at a time; another one asked for meanwhile resolves false. */
    const exclusive = useCallback(
        async (action: () => Promise<boolean>) => {
            if (navigatingRef.current) return false
            navigatingRef.current = true
            try {
                await waitForSave()
                return await action()
            } finally {
                navigatingRef.current = false
                flushDeferredCancel()
            }
        },
        [waitForSave, flushDeferredCancel],
    )

    const open = useCallback(
        <P, R>(view: ViewDef<P, R>, params: P, target: ViewTarget) => {
            const opener = focusedElement()
            return exclusive(async () => {
                if (!(await settle(entriesRef.current))) return false
                setStack([newEntry(view, params, target, opener)])
                return true
            })
        },
        [exclusive, settle, setStack],
    )

    /** Guarded back to the first `count` views, tied to the view that was on top when it was asked for. */
    const backTo = useCallback(
        (count: number) => {
            const requester = entriesRef.current.at(-1)?.key
            return exclusive(async () => {
                const current = entriesRef.current
                if (current.at(-1)?.key !== requester) return false
                if (current.length <= count) return true
                if (!(await settle(current.slice(count)))) return false
                setStack(current.slice(0, count))
                return true
            })
        },
        [exclusive, settle, setStack],
    )
    const closeAll = useCallback(
        () =>
            exclusive(async () => {
                if (entriesRef.current.length === 0) return true
                if (!(await settle(entriesRef.current))) return false
                setStack([])
                return true
            }),
        [exclusive, settle, setStack],
    )
    const back = useCallback(() => backTo(Math.max(0, entriesRef.current.length - 1)), [backTo])

    const cancel = useCallback(() => {
        if (savingRef.current || navigatingRef.current) {
            deferredCancelRef.current = entriesRef.current.at(-1)?.key ?? null
            return
        }
        setStack(entriesRef.current.slice(0, -1))
    }, [setStack])

    const finish = useCallback(
        (entryKey: number, result: unknown) => {
            const entry = entriesRef.current.at(-1)
            if (entry?.key !== entryKey) return
            // In a leave question the parent asks next: its form must hold the result by then.
            if (navigatingRef.current) flushSync(() => entry.onResult?.(result))
            else entry.onResult?.(result)
            cancel()
        },
        [cancel],
    )

    const push = useCallback(
        <C, CR>(
            parentKey: number,
            view: ViewDef<C, CR>,
            params: C,
            target: ViewTarget,
            onResult?: (result: CR) => void,
        ) => {
            const opener = focusedElement()
            return exclusive(async () => {
                const current = entriesRef.current
                if (current.length >= MAX_DEPTH || current.at(-1)?.key !== parentKey) return false
                const settled = await settle(needsCleanParents(view) ? current : [])
                if (!settled) return false
                const entry = newEntry(view, params, target, opener)
                // Only this view's own `finish` calls it.
                if (onResult) entry.onResult = (result) => onResult(result as CR)
                // A settled parent mounts again: no stale dirty form stays under the child.
                setStack([...remountSettled(current, settled), entry])
                return true
            })
        },
        [exclusive, settle, setStack],
    )

    /** The view `entryKey` gives its place, its opener and its result to a new view. */
    const replace = useCallback(
        <C, CR>(entryKey: number, view: ViewDef<C, CR>, params: C, target: ViewTarget) =>
            exclusive(async () => {
                const current = entriesRef.current
                const last = current.at(-1)
                if (last?.key !== entryKey) return false
                const settled = await settle(needsCleanParents(view) ? current : [last])
                if (!settled) return false
                const entry = newEntry(view, params, target, last.returnFocus)
                entry.onResult = last.onResult
                setStack([...remountSettled(current.slice(0, -1), settled), entry])
                return true
            }),
        [exclusive, settle, setStack],
    )

    /** New params for the view `entryKey`, in place: no remount, no navigation. */
    const setParams = useCallback((entryKey: number, params: unknown) => {
        const next = entriesRef.current.map((entry) =>
            entry.key === entryKey ? {...entry, params} : entry,
        )
        entriesRef.current = next
        setEntries(next)
    }, [])

    const save = useCallback(
        async (entryKey: number) => {
            const form = formsRef.current[entryKey]
            if (!form || navigatingRef.current) return
            const result = await runSave(entryKey)
            if (result === true && form.closeOnSave !== false) {
                deferredCancelRef.current = null
                // A picker over it has written its edits: it leaves with the view that opened it.
                const index = entriesRef.current.findIndex((entry) => entry.key === entryKey)
                if (index >= 0) setStack(entriesRef.current.slice(0, index))
                return
            }
            if (result === false && !savingRef.current) showFailure(entryKey)
            flushDeferredCancel()
        },
        [runSave, setStack, flushDeferredCancel, showFailure],
    )
    saveRef.current = save

    /** What the back button and Escape do: a step inside the view goes back before the view. */
    const goBack = useCallback((): Promise<boolean> => {
        const top = entriesRef.current.at(-1)
        const step = top ? stepsRef.current[top.key] : undefined
        if (!step) return back()
        step.onBack()
        return Promise.resolve(true)
    }, [back])

    const top = entries.at(-1)
    const question =
        pending && leaveQuestion(pending, forms[pending.key], titles[pending.key]?.text)
    const dirty = saving || entries.some((entry) => hasUnsavedEdits(entry, forms))
    const depth = entries.length
    const title = (top && titles[top.key]?.text) || null
    const stack = useMemo<ViewStack>(
        () => ({open, closeAll, back: goBack, dirty, depth, title}),
        [open, closeAll, goBack, dirty, depth, title],
    )
    return {
        stack,
        entries,
        forms,
        steps,
        titles,
        headers,
        saving,
        question,
        asking,
        direction,
        pendingFocusRef,
        backTo,
        goBack,
        /** For a mounted view: what it reports, and the moves of its `nav`. */
        view: {
            setForms,
            setSteps,
            setTitles,
            setHeaders,
            push,
            replace,
            setParams,
            back,
            cancel,
            finish,
            save,
        },
    }
}

export type ViewStackNav = ReturnType<typeof useViewStackNav>
