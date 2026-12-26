import {createContext, useContext} from "react"

import type {RunCut} from "../../model"

/** The call the reader cut off in this turn, and how; null when they did not cut the run short. */
export const StoppedCallContext = createContext<{id: string; by: RunCut} | null>(null)

/** How the reader cut off one of these calls; null when none of them is the one. */
export const useStoppedCall = (calls: readonly {toolCallId?: string}[]): RunCut | null => {
    const cut = useContext(StoppedCallContext)
    return cut !== null && calls.some((call) => call.toolCallId === cut.id) ? cut.by : null
}
