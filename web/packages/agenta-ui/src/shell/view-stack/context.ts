import {createContext, useContext} from "react"

import type {PaneAction, PaneMenuItem} from "../pane"

import type {ViewApply, ViewForm, ViewInnerStep, ViewRequest, ViewStack} from "./types"

/** Actions and ··· rows of a view's header. */
export interface ViewHeader {
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
    /** The ··· shows with or without rows, off, with this tooltip. */
    menuDisabledReason?: string
}

/** `mono`: the title is a name of code (an environment variable). */
export interface ViewTitle {
    text: string
    mono: boolean
}

/**
 * Internal: what a mounted view reports to its host. A report gives back its own removal, which
 * leaves alone what another part of the view reported in the meantime.
 */
export interface ViewEntryApi {
    apply: ViewApply
    setStep: (step: ViewInnerStep) => () => void
    setForm: (form: ViewForm) => () => void
    /** Null while the title loads. */
    setTitle: (title: ViewTitle | null) => void
    setHeader: (header: ViewHeader) => () => void
    setParams: (params: unknown) => void
}

export const ViewStackContext = createContext<ViewStack | null>(null)
export const ViewEntryContext = createContext<ViewEntryApi | null>(null)
/** Internal: where `ViewFooterStart` renders. The footer's slot for the top view, else null. */
export const ViewFooterStartContext = createContext<HTMLElement | null>(null)

/** Shows a view from outside its pane; false when the person kept editing another view. */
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
