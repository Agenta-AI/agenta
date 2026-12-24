import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type Dispatch,
    type KeyboardEvent,
    type ReactNode,
    type SetStateAction,
} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"

import {cn} from "../../foundation/utils/cn"
import {
    isFreeEscape,
    UnsavedChangesDialog,
    useIsPanePhone,
    usePaneAnnounce,
    usePaneToast,
    type LeaveAnswer,
    type LeaveProblem,
    type LeaveQuestion,
    type PaneCrumb,
} from "../pane"

import {
    ViewEntryContext,
    ViewFooterStartContext,
    ViewStackContext,
    type ViewEntryApi,
    type ViewHeader,
} from "./context"
import {useReportOpenViewItem} from "./openItem"
import {PaneViewChrome} from "./PaneViewChrome"
import {useSystemBack} from "./systemBack"
import type {
    ViewDef,
    ViewDepth,
    ViewForm,
    ViewNav,
    ViewPush,
    ViewSaveResult,
    ViewSectionCrumb,
    ViewStack,
    ViewTarget,
} from "./types"
import {viewEnterClass, type ViewDirection} from "./ViewStep"

interface Entry {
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

const MAX_DEPTH = 3

interface PendingQuestion extends LeaveQuestion {
    resolve: (answer: LeaveAnswer) => void
}

/**
 * Whether leaving `entry` can lose edits: an "on_save" view whose form differs from what it
 * loaded. An "immediate" view has written its edits already, so it never asks.
 */
const hasUnsavedEdits = (entry: Entry, forms: Record<number, ViewForm>): boolean =>
    entry.view.apply === "on_save" && Boolean(forms[entry.key]?.dirty)

/** How a dirty form was settled before an action: nothing to settle, dropped, or saved. */
type Settled = "clean" | "discarded" | "saved"

// Unique per open across hosts, so a reopened view mounts fresh. Never stored.
let lastEntryKey = 0
const newEntry = (
    view: ViewDef<unknown>,
    params: unknown,
    target: ViewTarget,
    returnFocus: HTMLElement | null,
): Entry => ({
    key: ++lastEntryKey,
    view,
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
const remount = (entry: Entry): Entry => ({...entry, key: ++lastEntryKey})

export interface ViewStackHostProps {
    /** The first crumb (the tab's name). Without it the path starts at the first view. */
    rootTitle?: string
    /** The crumb of a view's section, or null where the host draws none. */
    resolveSection?: (section: string) => ViewSectionCrumb | null
    /** Escape with no open view. A pane needs none: its frame closes itself. */
    onEscapeAtRoot?: () => void
    /** A host with its own way out (a dialog): draws × in the header. */
    onClose?: () => void
    /** The root. It stays mounted while views are open. */
    children: ReactNode
}

/**
 * Owns the view stack of one container. `children` is the root: it stays mounted (hidden) while
 * a view is open, so it keeps its state. Each open view stays mounted while a child covers it,
 * so a picker never drops its parent's form.
 */
export function ViewStackHost({
    rootTitle,
    resolveSection,
    onEscapeAtRoot,
    onClose,
    children,
}: ViewStackHostProps) {
    const phone = useIsPanePhone()
    const [entries, setEntries] = useState<Entry[]>([])
    const [forms, setForms] = useState<Record<number, ViewForm>>({})
    const [titles, setTitles] = useState<Record<number, string | null>>({})
    const [headers, setHeaders] = useState<Record<number, ViewHeader>>({})
    // The footer's slot for the top view's `ViewFooterStart`.
    const [footerStart, setFooterStart] = useState<HTMLElement | null>(null)
    const [saving, setSaving] = useState(false)
    const [question, setQuestion] = useState<PendingQuestion | null>(null)
    const t = useT(viewStackCatalog, commonCatalog, paneCatalog)
    const {show: showToast, dismiss: dismissToast} = usePaneToast()
    const announce = usePaneAnnounce()
    // The root animates only when a view gives it back its place, not on the first paint.
    const [viewOpened, setViewOpened] = useState(false)
    if (entries.length > 0 && !viewOpened) setViewOpened(true)
    // Which way the last navigation went: the view that shows enters from that side.
    const [direction, setDirection] = useState<ViewDirection>("forward")

    // Refs mirror the state for the async actions, which must read the latest values.
    const entriesRef = useRef(entries)
    entriesRef.current = entries
    const formsRef = useRef(forms)
    formsRef.current = forms
    const savingRef = useRef<Promise<ViewSaveResult> | null>(null)
    // One guarded navigation at a time, from its first wait to its stack update.
    const navigatingRef = useRef(false)
    // A view that left by itself (`nav.cancel()`) while a save ran or the dialog asked: it leaves
    // once that ends, if it is still on top.
    const deferredCancelRef = useRef<number | null>(null)
    const hostRef = useRef<HTMLDivElement>(null)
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

    /**
     * One save at a time; a second call while one runs is ignored (resolves false). A failure of
     * the Save button shows a toast with Retry; the leave dialog shows its own.
     */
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
            if (result !== false) clearFailure()
            return result
        },
        [announce, clearFailure, t],
    )

    const ask = useCallback(
        (form: ViewForm, saveFailed: boolean) =>
            new Promise<LeaveAnswer>((resolve) => {
                const problem: LeaveProblem | undefined = saveFailed
                    ? {kind: "save-failed", reason: form.saveErrorText}
                    : form.valid
                      ? undefined
                      : {kind: "invalid", reason: form.invalidReason}
                setQuestion({
                    title: form.leaveTitle,
                    description: form.leaveDescription,
                    saveLabel: form.saveLabel,
                    offer: form.leaveCanSave === false ? "discard-only" : "save",
                    problem,
                    resolve: (answer) => {
                        // The dialog stays while its Save runs.
                        if (answer !== "save") setQuestion(null)
                        resolve(answer)
                    },
                })
            }),
        [],
    )

    /**
     * Settle the one dirty form among `scope` before an action. Resolves false when the person
     * kept editing; the action must then not run. A failed "Save changes" asks again with the
     * error, so the failure shows even when the dirty form sits under a picker.
     */
    const settle = useCallback(
        async (scope: Entry[]): Promise<Settled | false> => {
            const dirty = scope.find((entry) => hasUnsavedEdits(entry, formsRef.current))
            if (!dirty) return "clean"
            let saveFailed = false
            for (;;) {
                const form = formsRef.current[dirty.key]
                // Defensive: the navigation lock keeps the view in place while the dialog asks.
                if (!form) return "clean"
                const answer = await ask(form, saveFailed)
                if (answer === "keep") return false
                if (answer === "discard") return "discarded"
                const result = await runSave(dirty.key)
                if (result === false) {
                    saveFailed = true
                    continue
                }
                setQuestion(null)
                // A step of the form worked: the person stays on it, as with "Keep editing".
                return result === "stay" ? false : "saved"
            }
        },
        [ask, runSave],
    )

    /** Set the whole stack. Forms and titles of views that leave go with them. */
    const setStack = useCallback(
        (next: Entry[]) => {
            const kept = new Set(next.map((entry) => entry.key))
            const keep = <T,>(prev: Record<number, T>) => {
                const out: Record<number, T> = {}
                for (const [key, value] of Object.entries(prev)) {
                    if (kept.has(Number(key))) out[Number(key)] = value
                }
                return out
            }
            setForms(keep)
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

    /** Run a cancel that arrived while a save ran or the dialog asked, if its view is still on top. */
    const flushDeferredCancel = useCallback(() => {
        const key = deferredCancelRef.current
        deferredCancelRef.current = null
        const current = entriesRef.current
        if (key !== null && current.at(-1)?.key === key) setStack(current.slice(0, -1))
    }, [setStack])

    /**
     * Runs one guarded navigation. Another one asked for meanwhile (a second click while the
     * dialog asks or a save runs) is dropped and resolves false.
     */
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
                setStack([newEntry(view as ViewDef<unknown>, params, target, opener)])
                return true
            })
        },
        [exclusive, settle, setStack],
    )

    /**
     * Guarded back to the first `count` views. Tied to the view that was on top when it was asked
     * for, so a back held behind a save does not leave a second view.
     */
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
            entry.onResult?.(result)
            cancel()
        },
        [cancel],
    )

    /**
     * One editable form at a time: a child with its own form needs clean views under it. A picker
     * ("immediate") opens over a dirty one, which keeps its edits. After Save or Discard that view
     * mounts again, so no stale dirty form stays under the child. False: kept editing.
     */
    const parentsForChild = useCallback(
        async (parents: Entry[], child: ViewDef<unknown>): Promise<Entry[] | false> => {
            if (child.apply !== "on_save") return parents
            const dirty = parents.find((entry) => hasUnsavedEdits(entry, formsRef.current))
            if (!(await settle(parents))) return false
            return parents.map((entry) => (entry === dirty ? remount(entry) : entry))
        },
        [settle],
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
                const child = view as ViewDef<unknown>
                const parents = await parentsForChild(current, child)
                if (!parents) return false
                const entry = newEntry(child, params, target, opener)
                entry.onResult = onResult as Entry["onResult"]
                setStack([...parents, entry])
                return true
            })
        },
        [exclusive, parentsForChild, setStack],
    )

    /** The view `entryKey` gives its place, its opener and its result to a new view. */
    const replace = useCallback(
        <C, CR>(entryKey: number, view: ViewDef<C, CR>, params: C, target: ViewTarget) =>
            exclusive(async () => {
                const current = entriesRef.current
                const last = current.at(-1)
                if (last?.key !== entryKey) return false
                if (!(await settle([last]))) return false
                const child = view as ViewDef<unknown>
                const parents = await parentsForChild(current.slice(0, -1), child)
                if (!parents) return false
                const entry = newEntry(child, params, target, last.returnFocus)
                entry.onResult = last.onResult
                setStack([...parents, entry])
                return true
            }),
        [exclusive, settle, parentsForChild, setStack],
    )

    /** New params for the view `entryKey`, in place: no remount, no navigation. */
    const setParams = useCallback((entryKey: number, params: unknown) => {
        const next = entriesRef.current.map((entry) =>
            entry.key === entryKey ? {...entry, params} : entry,
        )
        entriesRef.current = next
        setEntries(next)
    }, [])

    const saveRef = useRef<() => Promise<void>>(async () => undefined)
    const save = useCallback(async () => {
        const top = entriesRef.current.at(-1)
        if (!top || navigatingRef.current) return
        const form = formsRef.current[top.key]
        const result = await runSave(top.key)
        if (result === true && form?.closeOnSave !== false) {
            deferredCancelRef.current = null
            setStack(entriesRef.current.filter((entry) => entry.key !== top.key))
            return
        }
        if (result === false && form && !savingRef.current) {
            failedRef.current = {
                key: top.key,
                toast: showToast({
                    id: `view-save-${top.key}`,
                    kind: "error",
                    text: form.saveErrorText ?? t("ui.viewStack.saveFailed"),
                    action: {label: t("common.retry"), onSelect: () => void saveRef.current()},
                    pinned: true,
                }),
            }
        }
        flushDeferredCancel()
    }, [runSave, setStack, flushDeferredCancel, showToast, t])
    saveRef.current = save

    // On a phone each open view is a level of the browser back, guarded like the back arrow.
    const top = entries.at(-1)
    const topForm = top ? forms[top.key] : undefined
    const goBack = topForm?.step?.onBack ?? (() => void back())
    useSystemBack(phone ? entries.length : 0, "view", topForm?.step?.onBack ?? back)

    const dirty = saving || entries.some((entry) => hasUnsavedEdits(entry, forms))
    const depth = entries.length as 0 | ViewDepth
    const title = (top && titles[top.key]) || null
    useReportOpenViewItem(entries, titles)

    const stack = useMemo<ViewStack>(
        () => ({open, closeAll, back, dirty, depth, title}),
        [open, closeAll, back, dirty, depth, title],
    )

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!isFreeEscape(event)) return
        const top = entriesRef.current.at(-1)
        if (top) {
            event.preventDefault()
            // Like the header: a step inside the view goes back first.
            const stepBack = formsRef.current[top.key]?.step?.onBack
            if (!stepBack) {
                void back()
                return
            }
            stepBack()
            // The step that had focus may be gone; the view keeps it so the next Escape works.
            requestAnimationFrame(() => {
                const host = hostRef.current
                if (host && !host.contains(document.activeElement)) {
                    host.querySelector<HTMLElement>("[data-view-top]")?.focus({preventScroll: true})
                }
            })
            return
        }
        if (onEscapeAtRoot) {
            event.preventDefault()
            onEscapeAtRoot()
        }
    }

    // After a back, focus returns to what opened the view that left, else to the view now on top.
    useEffect(() => {
        const target = pendingFocusRef.current
        if (target === undefined) return
        pendingFocusRef.current = undefined
        const host = hostRef.current
        if (target?.isConnected && host?.contains(target)) target.focus({preventScroll: true})
        if (target && document.activeElement === target) return
        host?.querySelector<HTMLElement>("[data-view-top]")?.focus({preventScroll: true})
    }, [entries])

    const section = entries[0]?.view.section
    const sectionCrumb = section ? resolveSection?.(section) : null
    const openSection = async () => {
        if (await closeAll()) sectionCrumb?.onSelect()
    }
    const crumbs: PaneCrumb[] = []
    if (rootTitle !== undefined)
        crumbs.push({
            key: "root",
            title: {kind: "text", text: rootTitle},
            onSelect: () => void closeAll(),
        })
    if (sectionCrumb)
        crumbs.push({
            key: "section",
            title: {kind: "text", text: sectionCrumb.title},
            onSelect: () => void openSection(),
        })
    entries.forEach((entry, index) => {
        const title = titles[entry.key]
        crumbs.push({
            key: String(entry.key),
            title: title ? {kind: "text", text: title} : {kind: "loading"},
            onSelect:
                index < entries.length - 1
                    ? () => void backTo(index + 1)
                    : topForm?.step
                      ? goBack
                      : undefined,
        })
    })
    if (topForm?.step) crumbs.push({key: "step", title: {kind: "text", text: topForm.step.title}})

    return (
        <ViewStackContext.Provider value={stack}>
            <div ref={hostRef} className="contents" onKeyDown={onKeyDown}>
                {/* Back at the root, its body enters from the left (MOTION-01). */}
                <div
                    className={viewOpened ? "ag-view-root-back" : undefined}
                    style={{display: top ? "none" : "contents"}}
                    // Once: a tab that mounts later must not play it again.
                    onAnimationEnd={(event) => {
                        if (event.animationName === "ag-view-in-back") setViewOpened(false)
                    }}
                >
                    {children}
                </div>
                {top ? (
                    <PaneViewChrome
                        crumbs={crumbs}
                        header={headers[top.key] ?? null}
                        onBack={crumbs.length > 1 ? goBack : undefined}
                        onClose={onClose}
                        apply={top.view.apply}
                        hideFooter={
                            (phone && Boolean(top.view.readOnlyOnPhone)) ||
                            top.view.actionRow === false ||
                            topForm?.actionRow === false
                        }
                        form={topForm ?? null}
                        saving={saving}
                        footerStartRef={setFooterStart}
                        onCancel={topForm?.cancel ?? cancel}
                        onSave={() => void save()}
                    >
                        {entries.map((entry, index) => (
                            <MountedView
                                key={entry.key}
                                entry={entry}
                                isTop={entry === top}
                                direction={direction}
                                saving={saving}
                                depth={(index + 1) as ViewDepth}
                                readOnly={phone && Boolean(entry.view.readOnlyOnPhone)}
                                footerStart={entry === top ? footerStart : null}
                                setForms={setForms}
                                setTitles={setTitles}
                                setHeaders={setHeaders}
                                push={push}
                                replace={replace}
                                setParams={setParams}
                                back={back}
                                cancel={cancel}
                                finish={finish}
                                save={save}
                            />
                        ))}
                    </PaneViewChrome>
                ) : null}
            </div>
            <UnsavedChangesDialog
                question={question}
                saving={saving && question !== null}
                onAnswer={(answer) => question?.resolve(answer)}
            />
        </ViewStackContext.Provider>
    )
}

type EntryMap<T> = Dispatch<SetStateAction<Record<number, T>>>

const withEntry = <T,>(prev: Record<number, T>, key: number, value: T | null) => {
    if (value !== null) return prev[key] === value ? prev : {...prev, [key]: value}
    if (!(key in prev)) return prev
    const next = {...prev}
    delete next[key]
    return next
}

const MountedView = ({
    entry,
    isTop,
    direction,
    saving,
    depth,
    readOnly,
    footerStart,
    setForms,
    setTitles,
    setHeaders,
    push,
    replace,
    setParams,
    back,
    cancel,
    finish,
    save,
}: {
    entry: Entry
    isTop: boolean
    direction: ViewDirection
    saving: boolean
    depth: ViewDepth
    readOnly: boolean
    footerStart: HTMLElement | null
    setForms: EntryMap<ViewForm>
    setTitles: EntryMap<string | null>
    setHeaders: EntryMap<ViewHeader>
    push: <C, CR>(
        parentKey: number,
        view: ViewDef<C, CR>,
        params: C,
        target: ViewTarget,
        onResult?: (result: CR) => void,
    ) => Promise<boolean>
    replace: <C, CR>(
        entryKey: number,
        view: ViewDef<C, CR>,
        params: C,
        target: ViewTarget,
    ) => Promise<boolean>
    setParams: (entryKey: number, params: unknown) => void
    back: () => Promise<boolean>
    cancel: () => void
    finish: (entryKey: number, result: unknown) => void
    save: () => Promise<void>
}) => {
    const {key} = entry
    const api = useMemo<ViewEntryApi>(
        () => ({
            setForm: (form) => setForms((prev) => withEntry(prev, key, form)),
            setTitle: (title) => setTitles((prev) => withEntry(prev, key, title)),
            setHeader: (header) => setHeaders((prev) => withEntry(prev, key, header)),
            setParams: (params) => setParams(key, params),
        }),
        [key, setForms, setTitles, setHeaders, setParams],
    )
    const nav = useMemo<ViewNav<unknown>>(() => {
        const pushChild: ViewPush = (view, params, target, onResult) =>
            push(key, view, params, target, onResult)
        return {
            depth,
            push: depth < MAX_DEPTH ? pushChild : null,
            replace: (view, params, target) => replace(key, view, params, target),
            back,
            cancel,
            finish: (result) => finish(key, result),
            save,
        }
    }, [depth, key, push, replace, back, cancel, finish, save])
    const Component = entry.view.Component
    const ref = useRef<HTMLDivElement>(null)
    const openedOnTop = useRef(isTop)
    // A new view takes focus, so Escape works at once; a field that autofocused keeps it.
    useEffect(() => {
        const node = ref.current
        if (openedOnTop.current && node && !node.contains(document.activeElement)) {
            node.focus({preventScroll: true})
        }
    }, [])
    return (
        <div
            ref={ref}
            tabIndex={-1}
            data-view-top={isTop ? "" : undefined}
            // From the right when it opens; from the left when a child gives back its place.
            className={cn(
                isTop && viewEnterClass(direction),
                "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto outline-none",
            )}
            style={isTop ? undefined : {display: "none"}}
            // While its Save runs the view takes no input: an edit made then would not be in the
            // request, and success closes the view.
            inert={isTop && saving}
            aria-busy={isTop && saving}
        >
            <ViewEntryContext.Provider value={api}>
                <ViewFooterStartContext.Provider value={footerStart}>
                    <Component
                        params={entry.params}
                        target={entry.target}
                        nav={nav as ViewNav}
                        readOnly={readOnly || undefined}
                    />
                </ViewFooterStartContext.Provider>
            </ViewEntryContext.Provider>
        </div>
    )
}
