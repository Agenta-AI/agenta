/**
 * Which layout a question form of several questions opens in: every question on one screen
 * (`all`), or one question at a time with a review (`one`).
 *
 * The person's last pick is kept in this browser and wins for every later form. Without a pick,
 * the agent's `x-ag-stepper: true` asks for one at a time; otherwise all questions show at once.
 */
import {useCallback, useState} from "react"

export type ElicitationLayout = "all" | "one"

export const ELICITATION_LAYOUT_KEY = "agenta:elicitation-layout"

const readLayout = (): ElicitationLayout | null => {
    try {
        const stored = window.localStorage?.getItem(ELICITATION_LAYOUT_KEY)
        return stored === "all" || stored === "one" ? stored : null
    } catch {
        return null
    }
}

const writeLayout = (layout: ElicitationLayout): void => {
    try {
        window.localStorage?.setItem(ELICITATION_LAYOUT_KEY, layout)
    } catch {
        // Private mode, quota, no storage: the pick still holds for this card.
    }
}

export const useElicitationLayout = (
    prefersStepper: boolean,
): [ElicitationLayout, (layout: ElicitationLayout) => void] => {
    const [layout, setLayoutState] = useState<ElicitationLayout>(
        () => readLayout() ?? (prefersStepper ? "one" : "all"),
    )
    const setLayout = useCallback((next: ElicitationLayout) => {
        setLayoutState(next)
        writeLayout(next)
    }, [])
    return [layout, setLayout]
}
