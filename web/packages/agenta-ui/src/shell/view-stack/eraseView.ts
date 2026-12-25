import type {ViewDef, ViewRequest, ViewTarget} from "./types"

/** The one place that forgets the types of a view: a stack holds views of any params and result. */
export const eraseView = <P, R>(view: ViewDef<P, R>) => view as unknown as ViewDef<unknown>

export const viewRequest = <P, R>(
    view: ViewDef<P, R>,
    params: P,
    target: ViewTarget,
): ViewRequest => ({view: eraseView(view), params, target})
