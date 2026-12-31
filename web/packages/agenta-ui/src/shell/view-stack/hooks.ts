import {createElement, useContext, useEffect, useRef, type ReactNode} from "react"

import {createPortal} from "react-dom"

import {useViewEntry, ViewFooterStartContext, ViewHeaderEndContext} from "./context"
import type {ViewDef, ViewForm} from "./types"

/** Identity helper that types a view definition. */
export const defineView = <P>(def: ViewDef<P>): ViewDef<P> => def

/**
 * Called once in the body of an "on_save" view. The stack reads `dirty` to guard leaving, and
 * calls the latest `save` for Save and for "Save changes".
 */
export const useViewForm = (form: ViewForm): void => {
    const {setForm} = useViewEntry("useViewForm")
    const saveRef = useRef(form.save)
    saveRef.current = form.save
    const cancelRef = useRef(form.cancel)
    cancelRef.current = form.cancel
    const backRef = useRef(form.back)
    backRef.current = form.back
    const {
        dirty,
        valid,
        leaveDescription,
        saveLabel,
        savingLabel,
        actionRow,
        leaveTitle,
        leaveCanSave,
        saveWhenClean,
        closeOnSave,
        backTitle,
        invalidReason,
    } = form
    const hasCancel = Boolean(form.cancel)
    const hasBack = Boolean(form.back)
    useEffect(() => {
        setForm({
            dirty,
            valid,
            leaveDescription,
            saveLabel,
            savingLabel,
            actionRow,
            leaveTitle,
            leaveCanSave,
            saveWhenClean,
            closeOnSave,
            invalidReason,
            cancel: hasCancel ? () => cancelRef.current?.() : undefined,
            back: hasBack ? () => backRef.current?.() : undefined,
            backTitle,
            save: () => saveRef.current(),
        })
    }, [
        setForm,
        dirty,
        valid,
        leaveDescription,
        saveLabel,
        savingLabel,
        actionRow,
        leaveTitle,
        leaveCanSave,
        saveWhenClean,
        closeOnSave,
        backTitle,
        invalidReason,
        hasCancel,
        hasBack,
    ])
    useEffect(() => () => setForm(null), [setForm])
}

/**
 * Renders its children at the left of the chrome's action row, on the row of Cancel and Save or
 * Done (canvas F02: "Remove from agent"). Nothing shows while the view is not on top or the chrome
 * draws no action row; it leaves with the view.
 */
export const ViewFooterStart = ({
    children,
    ownLineOnPhone = false,
}: {
    children: ReactNode
    /** On a phone, a line of its own above the buttons (a status text, not a control). */
    ownLineOnPhone?: boolean
}) => {
    useViewEntry("ViewFooterStart") // only inside a view
    const footerStart = useContext(ViewFooterStartContext)
    if (!footerStart) return null
    const content = ownLineOnPhone
        ? createElement("span", {"data-footer-line": "", className: "contents"}, children)
        : children
    return createPortal(content, footerStart)
}

/**
 * The header slot for the top view's tools (an editor toolbar, a view switch), on the line of its
 * back link; null where the chrome has none (a phone, a drawer), and the view draws its own band.
 */
export const useViewHeaderSlot = (): HTMLElement | null => {
    useViewEntry("useViewHeaderSlot") // only inside a view
    return useContext(ViewHeaderEndContext)
}

/**
 * Replace the view's params in place: the view stays mounted with its local state. For a view
 * whose item address changed (a rename that moves its key), so the stack reports the new address.
 */
export const useSetViewParams = <P>(): ((params: P) => void) =>
    useViewEntry("useSetViewParams").setParams

/** The view reports its breadcrumb title. A renamed item updates the crumb at once. */
export const useViewTitle = (title: string): void => {
    const {setTitle} = useViewEntry("useViewTitle")
    useEffect(() => {
        setTitle(title)
    }, [setTitle, title])
}
