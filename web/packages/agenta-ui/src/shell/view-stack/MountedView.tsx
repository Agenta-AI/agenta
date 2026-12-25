import {useEffect, useMemo, useRef} from "react"

import {cn} from "../../foundation/utils/cn"

import {ViewEntryContext, ViewFooterStartContext, type ViewEntryApi} from "./context"
import type {ViewDepth, ViewNav, ViewPush} from "./types"
import {MAX_DEPTH, type EntryMap, type ViewEntry, type ViewStackNav} from "./useViewStackNav"
import {viewEnterClass, type ViewDirection} from "./ViewStep"

const withEntry = <T,>(prev: EntryMap<T>, key: number, value: T | null) => {
    if (value !== null) return prev[key] === value ? prev : {...prev, [key]: value}
    if (!(key in prev)) return prev
    const next = {...prev}
    delete next[key]
    return next
}

/** One open view. It stays mounted, hidden, while a child covers it. */
export const MountedView = ({
    entry,
    isTop,
    direction,
    saving,
    depth,
    readOnly,
    footerStart,
    actions,
}: {
    entry: ViewEntry
    isTop: boolean
    direction: ViewDirection
    saving: boolean
    depth: ViewDepth
    readOnly: boolean
    footerStart: HTMLElement | null
    actions: ViewStackNav["view"]
}) => {
    const {key} = entry
    const {apply} = entry.view
    const {setForms, setSteps, setTitles, setHeaders, setParams} = actions
    const {push, replace, back, cancel, finish, save} = actions
    const api = useMemo<ViewEntryApi>(
        () => ({
            apply,
            setStep: (step) => setSteps((prev) => withEntry(prev, key, step)),
            setForm: (form) => setForms((prev) => withEntry(prev, key, form)),
            setTitle: (title) => setTitles((prev) => withEntry(prev, key, title)),
            setHeader: (header) => setHeaders((prev) => withEntry(prev, key, header)),
            setParams: (params) => setParams(key, params),
        }),
        [key, apply, setForms, setSteps, setTitles, setHeaders, setParams],
    )
    const nav = useMemo<ViewNav>(() => {
        const pushChild: ViewPush = (view, params, target, onResult) =>
            push(key, view, params, target, onResult)
        return {
            depth,
            push: depth < MAX_DEPTH ? pushChild : null,
            replace: (view, params, target) => replace(key, view, params, target),
            back,
            cancel,
            finish: (result) => finish(key, result),
            save: () => save(key),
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
                        nav={nav}
                        readOnly={readOnly || undefined}
                    />
                </ViewFooterStartContext.Provider>
            </ViewEntryContext.Provider>
        </div>
    )
}
