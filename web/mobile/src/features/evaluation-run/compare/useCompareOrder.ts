import {useMemo} from "react"

import {compareRunOrder, runHeaderAtomFamily} from "@agenta/entities/evaluationRun"
import {atom, useAtomValue} from "jotai"

/**
 * The compared runs (the page's run and `compareIds`) in the order they were created, and each
 * run's color slot in that order. The order and the colors depend on the runs only, so a run has
 * the same color and place on every run page that opens the comparison.
 */
export function useCompareOrder(runId: string, compareIds: readonly string[]) {
    const key = [runId, ...compareIds].join(",")
    const createdAtsAtom = useMemo(() => {
        const ids = key.split(",").filter(Boolean)
        return atom((get) =>
            ids.map((id) => ({id, createdAt: get(runHeaderAtomFamily(id))?.createdAt})),
        )
    }, [key])
    const runs = useAtomValue(createdAtsAtom)
    return useMemo(() => {
        const order = compareRunOrder(runs)
        return {order, slotOf: (id: string) => Math.max(0, order.indexOf(id))}
    }, [runs])
}
