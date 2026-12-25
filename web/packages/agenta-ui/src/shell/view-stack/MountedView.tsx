import {useContext, useEffect, useMemo, useRef, type Dispatch, type SetStateAction} from "react"

import {cn} from "../../foundation/utils/cn"
import {PaneFooterSlotContext} from "../pane"

import {ViewEntryContext, ViewFooterStartContext, type ViewEntryApi} from "./context"
import type {ViewNav, ViewPush} from "./types"
import type {EntryMap, ViewEntry, ViewStackNav} from "./useViewStackNav"
import {viewEnterClass, type ViewDirection} from "./ViewStep"

type SetEntries<T> = Dispatch<SetStateAction<EntryMap<T>>>

/** Sets what this view reports; the result removes exactly that report. */
const report = <T,>(setEntries: SetEntries<T>, key: number, value: T) => {
    setEntries((prev) => ({...prev, [key]: value}))
    return () =>
        setEntries((prev) => {
            if (prev[key] !== value) return prev
            const {[key]: _, ...rest} = prev
            return rest
        })
}

/** One open view. It stays mounted, hidden, while a child covers it. */
export const MountedView = ({
    entry,
    isTop,
    direction,
    saving,
    canPush,
    readOnly,
    footerStart,
    actions,
}: {
    entry: ViewEntry
    isTop: boolean
    direction: ViewDirection
    saving: boolean
    canPush: boolean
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
            setStep: (step) => report(setSteps, key, step),
            setForm: (form) => report(setForms, key, form),
            setTitle: (title) =>
                setTitles((prev) => (prev[key] === title ? prev : {...prev, [key]: title})),
            setHeader: (header) => report(setHeaders, key, header),
            setParams: (params) => setParams(key, params),
        }),
        [key, apply, setForms, setSteps, setTitles, setHeaders, setParams],
    )
    const nav = useMemo<ViewNav>(() => {
        const pushChild: ViewPush = (view, params, target, onResult) =>
            push(key, view, params, target, onResult)
        return {
            push: canPush ? pushChild : null,
            replace: (view, params, target) => replace(key, view, params, target),
            back,
            cancel,
            finish: (result) => finish(key, result),
            save: () => save(key),
        }
    }, [canPush, key, push, replace, back, cancel, finish, save])
    // A covered view draws nothing at the foot: that place is the top view's.
    const footerSlot = useContext(PaneFooterSlotContext)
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
                "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto outline-none transition-opacity duration-[var(--duration-fast)]",
                isTop && saving && "opacity-50",
            )}
            style={isTop ? undefined : {display: "none"}}
            // No input while its Save runs: an edit made then would not be in the request.
            inert={isTop && saving}
            aria-busy={isTop && saving}
        >
            <ViewEntryContext.Provider value={api}>
                <PaneFooterSlotContext.Provider value={isTop ? footerSlot : null}>
                    <ViewFooterStartContext.Provider value={footerStart}>
                        <Component
                            params={entry.params}
                            target={entry.target}
                            nav={nav}
                            readOnly={readOnly || undefined}
                        />
                    </ViewFooterStartContext.Provider>
                </PaneFooterSlotContext.Provider>
            </ViewEntryContext.Provider>
        </div>
    )
}
