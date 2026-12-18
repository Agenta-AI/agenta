import {createContext, useContext} from "react"

/** The id of the call a stop cut off in this turn; null when the reader did not stop it. */
export const StoppedCallContext = createContext<string | null>(null)

/** Whether one of these calls is the one the stop cut off. */
export const useStoppedCall = (calls: readonly {toolCallId?: string}[]): boolean => {
    const cut = useContext(StoppedCallContext)
    return cut !== null && calls.some((call) => call.toolCallId === cut)
}
