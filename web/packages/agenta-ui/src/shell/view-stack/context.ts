import {createContext, useContext} from "react"

import type {PaneAction, PaneMenuItem} from "../pane"

import type {ViewApply, ViewForm, ViewInnerStep, ViewRequest, ViewStack} from "./types"

/** Actions and ··· rows of a view's header. */
export interface ViewHeader {
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
}

/** Internal: what a mounted view reports to its host. */
export interface ViewEntryApi {
    apply: ViewApply
    setStep: (step: ViewInnerStep | null) => void
    setForm: (form: ViewForm | null) => void
    /** Null while the title loads. */
    setTitle: (title: string | null) => void
    setHeader: (header: ViewHeader | null) => void
    setParams: (params: unknown) => void
}

export const ViewStackContext = createContext<ViewStack | null>(null)
export const ViewEntryContext = createContext<ViewEntryApi | null>(null)
/** Internal: where `ViewFooterStart` renders. The footer's slot for the top view, else null. */
export const ViewFooterStartContext = createContext<HTMLElement | null>(null)

/**
 * A host's way to show a view from outside its pane: a chat card opens the pane, then the view.
 * It resolves false when the person kept editing another view.
 */
export const ViewRequestContext = createContext<
    ((request: ViewRequest) => Promise<boolean>) | null
>(null)

/** The stack of the nearest `ViewStackHost`. For roots and containers. */
export const useViewStack = (): ViewStack => {
    const stack = useContext(ViewStackContext)
    if (!stack) throw new Error("useViewStack must be used inside a ViewStackHost")
    return stack
}

/** The stack of the nearest `ViewStackHost`, or null outside one. */
export const useOptionalViewStack = (): ViewStack | null => useContext(ViewStackContext)

export const useViewEntry = (hook: string): ViewEntryApi => {
    const entry = useContext(ViewEntryContext)
    if (!entry) throw new Error(`${hook} must be used inside a view of a ViewStackHost`)
    return entry
}
