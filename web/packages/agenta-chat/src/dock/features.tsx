import {createContext, useContext, useMemo, type ReactNode} from "react"

/**
 * The parts of the dock system a host can turn off. Every switch is on by default; a host sets
 * only what it wants off. Turning one off removes the feature, not just its control:
 *
 * - `alwaysAllow`: the "Always allow this tool" checkbox on approvals.
 * - `scopeSegment`: the Only you | Project segment on secrets and connections (off: the
 *   default scope, which follows the agent, is used and not shown).
 * - `childApprovals`: docks for approvals that sessions this chat started are waiting on.
 * - `batchApprovals`: several steps of one turn in one dock with Approve all; off, the steps come
 *   one dock at a time.
 * - `details`: the details inside an approval's message box.
 * - `phoneSheet`: the ··· bottom sheet on a phone (off: no ···; what it held is not offered).
 * - `agentIcon`: the chat agent's own icon and color on its requests (off: the plain robot mark,
 *   as the Builder shows).
 */
export interface DockFeatures {
    alwaysAllow: boolean
    scopeSegment: boolean
    childApprovals: boolean
    batchApprovals: boolean
    details: boolean
    phoneSheet: boolean
    agentIcon: boolean
}

export const DEFAULT_DOCK_FEATURES: Readonly<DockFeatures> = Object.freeze({
    alwaysAllow: true,
    scopeSegment: true,
    childApprovals: true,
    batchApprovals: true,
    details: true,
    phoneSheet: true,
    agentIcon: true,
})

const DockFeaturesContext = createContext<Readonly<DockFeatures>>(DEFAULT_DOCK_FEATURES)

/** Sets the dock features for everything inside; unset switches keep the outer value. */
export const DockFeaturesProvider = ({
    features,
    children,
}: {
    features: Partial<DockFeatures>
    children: ReactNode
}) => {
    const outer = useContext(DockFeaturesContext)
    const merged = useMemo(() => ({...outer, ...features}), [outer, features])
    return <DockFeaturesContext.Provider value={merged}>{children}</DockFeaturesContext.Provider>
}

export const useDockFeatures = (): Readonly<DockFeatures> => useContext(DockFeaturesContext)
