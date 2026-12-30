import {useContext, useEffect, useLayoutEffect, useRef, type ReactNode} from "react"

import {createPortal} from "react-dom"

import {useViewEntry, ViewFooterStartContext, type ViewHeader} from "./context"
import type {ViewDef, ViewForm, ViewInnerStep} from "./types"

/** Identity helper that types a view definition. */
export const defineView = <P, R = void>(def: ViewDef<P, R>): ViewDef<P, R> => def

/**
 * Called once in the body of an "on_save" view. The stack reads `dirty` to guard leaving, and
 * calls the latest `save` for Save and for the leave dialog.
 */
export const useViewForm = (form: ViewForm): void => {
    const {apply, setForm} = useViewEntry("useViewForm")
    if (apply === "immediate") throw new Error("An immediate view has no form: use useViewStep")
    const latest = useRef(form)
    latest.current = form
    // The functions are read when they run; only the data decides when the form is sent again.
    const {save: _save, cancel, ...data} = form
    const signature = JSON.stringify([data, Boolean(cancel)])
    // In the commit: a form that got its child's result says so before the leave question reads it.
    useLayoutEffect(() => {
        const {save: _, cancel: hasCancel, ...rest} = latest.current
        return setForm({
            ...rest,
            save: () => latest.current.save(),
            cancel: hasCancel ? () => latest.current.cancel?.() : undefined,
        })
    }, [setForm, signature])
}

/** The step inside the view that shows now, or null: a crumb after the view's, with its own Back. */
export const useViewStep = (step: ViewInnerStep | null): void => {
    const {setStep} = useViewEntry("useViewStep")
    const latest = useRef(step)
    latest.current = step
    const title = step?.title ?? null
    useEffect(() => {
        if (title === null) return
        return setStep({title, onBack: () => latest.current?.onBack()})
    }, [setStep, title])
}

/** The view reports its breadcrumb title; null while it loads. A renamed item updates the crumb at once. */
export const useViewTitle = (title: string | null, {mono = false}: {mono?: boolean} = {}): void => {
    const {setTitle} = useViewEntry("useViewTitle")
    useEffect(() => {
        setTitle(title === null ? null : {text: title, mono})
    }, [setTitle, title, mono])
}

/** The header actions and the ··· rows of this view. New arrays with the same data send nothing. */
export const useViewHeader = (header: ViewHeader): void => {
    const {setHeader} = useViewEntry("useViewHeader")
    const latest = useRef(header)
    latest.current = header
    const signature = JSON.stringify([
        header.actions?.map(({icon: _, onSelect: _run, ...data}) => data),
        header.menu?.map(({icon: _, onSelect: _run, ...data}) => data),
        header.menuDisabledReason,
    ])
    useEffect(() => {
        const {actions, menu, menuDisabledReason} = latest.current
        return setHeader({
            menuDisabledReason,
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
