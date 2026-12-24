import {useContext, useEffect, useRef, type ReactNode} from "react"

import {createPortal} from "react-dom"

import {useViewEntry, ViewFooterStartContext, type ViewHeader} from "./context"
import type {ViewDef, ViewForm} from "./types"

/** Identity helper that types a view definition. */
export const defineView = <P, R = void>(def: ViewDef<P, R>): ViewDef<P, R> => def

/**
 * Called once in the body of an "on_save" view. The stack reads `dirty` to guard leaving, and
 * calls the latest `save` for Save and for the leave dialog.
 */
export const useViewForm = (form: ViewForm): void => {
    const {setForm} = useViewEntry("useViewForm")
    const latest = useRef(form)
    latest.current = form
    // The functions are read when they run; only the data decides when the form is sent again.
    const {step, save: _save, cancel, ...data} = form
    const signature = JSON.stringify([data, step?.title ?? null, Boolean(cancel)])
    useEffect(() => {
        const {step: now, save: _, cancel: hasCancel, ...rest} = latest.current
        setForm({
            ...rest,
            save: () => latest.current.save(),
            cancel: hasCancel ? () => latest.current.cancel?.() : undefined,
            step: now ? {title: now.title, onBack: () => latest.current.step?.onBack()} : undefined,
        })
    }, [setForm, signature])
    useEffect(() => () => setForm(null), [setForm])
}

/** The view reports its breadcrumb title; null while it loads. A renamed item updates the crumb at once. */
export const useViewTitle = (title: string | null): void => {
    const {setTitle} = useViewEntry("useViewTitle")
    useEffect(() => {
        setTitle(title)
    }, [setTitle, title])
}

/** The header actions and the ··· rows of this view. New arrays with the same data send nothing. */
export const useViewHeader = (header: ViewHeader): void => {
    const {setHeader} = useViewEntry("useViewHeader")
    const latest = useRef(header)
    latest.current = header
    const signature = JSON.stringify([
        header.actions?.map(({icon: _, onSelect: _run, ...data}) => data),
        header.menu?.map(({icon: _, onSelect: _run, ...data}) => data),
    ])
    useEffect(() => {
        const {actions, menu} = latest.current
        setHeader({
            actions: actions?.map((action, index) => ({
                ...action,
                onSelect: () => latest.current.actions?.[index]?.onSelect(),
            })),
            menu: menu?.map((item, index) => ({
                ...item,
                onSelect: () => latest.current.menu?.[index]?.onSelect(),
            })),
        })
    }, [setHeader, signature])
    useEffect(() => () => setHeader(null), [setHeader])
}

/**
 * Its children at the left of the footer, on the row of Cancel and Save, for a real action of the
 * view ("Remove from agent"). Nothing shows while the view is covered or has no footer.
 */
export const ViewFooterStart = ({children}: {children: ReactNode}) => {
    useViewEntry("ViewFooterStart") // only inside a view
    const slot = useContext(ViewFooterStartContext)
    return slot ? createPortal(children, slot) : null
}

/**
 * Replace the view's params in place: the view stays mounted with its local state. For a view
 * whose item address changed (a rename that moves its key), so the stack reports the new address.
 */
export const useSetViewParams = <P>(): ((params: P) => void) =>
    useViewEntry("useSetViewParams").setParams
