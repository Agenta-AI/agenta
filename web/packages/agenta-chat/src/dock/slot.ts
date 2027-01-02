import {createContext, useCallback, useContext, useEffect, useRef} from "react"

import type {ClientToolOutputHandler} from "../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../skin"

/** How the dock in front got there: it opened, an edge brought it forward, or it did not move. */
export type DockArrival = "open" | "swap" | "none"

export interface DockAnswerOptions {
    /**
     * The outcome a screen reader hears once the answer lands, with the dock's name
     * ("Approved" → "Approved: Slack").
     */
    outcome: string
    /** The banner the dock comes back with when the call fails. Defaults to the error's message. */
    failureText?: string | ((error: unknown) => string)
}

/** What the stack gives each dock: where it stands, and the one way to answer it. */
export interface DockSlot {
    key: string
    name: string
    status: string
    /** The dock in front: it alone takes keys and shows key tooltips. */
    front: boolean
    arrival: DockArrival
    /** Its place among the waiting docks ("2 of 6"), when more than one waits. */
    place: {at: number; count: number} | null
    /** The last answer failed; the dock came back with this banner. */
    failure: string | null
    /**
     * Answers the dock. The dock folds at once and stays mounted (inert) until the request leaves;
     * if `run` throws or returns `false` it comes back with the same values and `failure`.
     * Resolves true when the answer landed.
     */
    answer: (run: () => unknown, options: DockAnswerOptions) => Promise<boolean>
    /** The user is working in this dock (a typed value): a new request then waits behind it. */
    setWorking: (working: boolean) => void
    /** This reader cannot answer the dock: on a phone it does not take the composer's place. */
    setLocked: (locked: boolean) => void
    /** Brings the composer back and folds the docks to a line; null while the composer shows. */
    reply: (() => void) | null
    /** What a busy dock is doing, for its edge when it waits behind ("Signing in, in another window"). */
    setActivity: (activity: string | null) => void
    /** Whether the keys on screen belong to this dock (two conversations can show docks). */
    ownsKeys: (element: HTMLElement) => boolean
}

export const DockSlotContext = createContext<DockSlot | null>(null)

/** The slot of the dock being rendered. Every dock renders inside a `DockStack`. */
export const useDockSlot = (): DockSlot => {
    const slot = useContext(DockSlotContext)
    if (!slot) throw new Error("A dock renders inside a DockStack")
    return slot
}

/** Answers the dock with a settle of its tool call: `(output, options)` sends that output. */
export const useSettleAnswer = (
    meta: Pick<ClientToolMeta, "toolName" | "toolCallId">,
    settle: ClientToolOutputHandler,
) => {
    const slot = useDockSlot()
    const {toolName, toolCallId} = meta
    return useCallback(
        (output: Record<string, unknown>, options: DockAnswerOptions) =>
            slot.answer(() => settle({toolName, toolCallId, output}), options),
        [slot, settle, toolName, toolCallId],
    )
}

/** The time a dock that closes on its own keeps its reason on screen. */
const SELF_CLOSE_MS = 2000

/** A dock that can no longer succeed answers itself once, `SELF_CLOSE_MS` after it ends. */
export const useSelfClose = (ended: boolean, run: () => unknown, outcome: string) => {
    const slot = useDockSlot()
    const fired = useRef(false)
    const latest = useRef({slot, run, outcome})
    latest.current = {slot, run, outcome}
    useEffect(() => {
        if (!ended || fired.current) return
        const timer = setTimeout(() => {
            fired.current = true
            const {slot: now, run: answer, outcome: said} = latest.current
            void now.answer(answer, {outcome: said})
        }, SELF_CLOSE_MS)
        return () => clearTimeout(timer)
    }, [ended])
}
