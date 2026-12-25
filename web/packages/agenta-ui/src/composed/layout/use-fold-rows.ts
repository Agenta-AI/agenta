import {Children, isValidElement, useEffect, useRef, useState, type ReactNode} from "react"

/** `duration-base`: a row that left is dropped once its motion is over. */
const FOLD_MS = 200

export type FoldPhase = "still" | "entering" | "leaving"

export interface FoldRow {
    key: string
    node: ReactNode
    phase: FoldPhase
}

interface FoldState {
    foldKey: string | undefined
    order: readonly string[]
    phases: ReadonlyMap<string, FoldPhase>
}

const keyOf = (child: ReactNode, index: number) =>
    isValidElement(child) && child.key !== null ? child.key : `text-${index}`

/** The rows of now, with each row that left still at its place until it has folded. */
const nextState = (
    before: FoldState,
    now: readonly string[],
    foldKey: string | undefined,
): FoldState => {
    const still = {foldKey, order: now, phases: new Map<string, FoldPhase>()}
    if (foldKey === undefined || foldKey !== before.foldKey) return still
    const phases = new Map(before.phases)
    const order = [...now]
    for (const key of now) {
        if (before.order.includes(key) && phases.get(key) !== "leaving") continue
        phases.set(key, "entering")
    }
    before.order.forEach((key, index) => {
        if (now.includes(key)) return
        const above = before.order.slice(0, index).findLast((each) => order.includes(each))
        order.splice(above === undefined ? 0 : order.indexOf(above) + 1, 0, key)
        phases.set(key, "leaving")
    })
    return {foldKey, order, phases}
}

/**
 * Rows that come and go while `foldKey` stays the same get a phase; with a new `foldKey` they swap
 * at once. `group` is the phase of the whole list: its first rows come, or its last ones go.
 */
export const useFoldRows = (
    children: ReactNode,
    foldKey: string | undefined,
): {rows: readonly FoldRow[]; group: FoldPhase} => {
    const nodes = new Map(
        Children.toArray(children).map((child, index) => [keyOf(child, index), child]),
    )
    const now = [...nodes.keys()]
    const [state, setState] = useState<FoldState>({foldKey, order: now, phases: new Map()})
    const present = state.order.filter((key) => state.phases.get(key) !== "leaving")
    let current = state
    // Set during render, or the row that left would be gone for one frame.
    if (
        foldKey !== state.foldKey ||
        now.length !== present.length ||
        now.some((key, index) => key !== present[index])
    ) {
        current = nextState(state, now, foldKey)
        setState(current)
    }
    // What a row that left looked like last.
    const drawn = useRef<ReadonlyMap<string, ReactNode>>(nodes)
    useEffect(() => {
        drawn.current = new Map([...drawn.current, ...nodes])
    })

    const {phases} = state
    useEffect(() => {
        if (phases.size === 0) return
        const timer = window.setTimeout(() => {
            drawn.current = new Map()
            setState((before) => ({
                ...before,
                order: before.order.filter((key) => before.phases.get(key) !== "leaving"),
                phases: new Map(),
            }))
        }, FOLD_MS)
        return () => window.clearTimeout(timer)
    }, [phases])

    const rows = current.order.map((key): FoldRow => {
        const phase = current.phases.get(key) ?? "still"
        return {key, node: nodes.get(key) ?? drawn.current.get(key), phase}
    })
    const all = (phase: FoldPhase) => rows.length > 0 && rows.every((row) => row.phase === phase)
    return {rows, group: all("entering") ? "entering" : all("leaving") ? "leaving" : "still"}
}
