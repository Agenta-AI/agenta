import {createContext, useContext, useMemo, type ReactNode} from "react"

/** Every feature of the pane that a host can turn off. Off removes the control and its path. */
export interface PaneFeatures {
    createWithAi: boolean
    scopeChip: boolean
    fileTree: boolean
    /** The pane can fill the page. */
    wideLayout: boolean
    /** Under 640px the pane is a phone view. Off: it floats, as on a medium window. */
    phoneLayout: boolean
    fullScreen: boolean
    addTab: boolean
    followBuilder: boolean
    undoRemove: boolean
    /** Private, Shared or Access in the session header. */
    accessButton: boolean
}

const DEFAULT_PANE_FEATURES: Readonly<PaneFeatures> = {
    createWithAi: true,
    scopeChip: true,
    fileTree: true,
    wideLayout: true,
    phoneLayout: true,
    fullScreen: true,
    addTab: true,
    followBuilder: true,
    undoRemove: true,
    accessButton: true,
}

const PaneFeaturesContext = createContext<Readonly<PaneFeatures>>(DEFAULT_PANE_FEATURES)

/** The only way to read a switch. */
export const usePaneFeatures = (): Readonly<PaneFeatures> => useContext(PaneFeaturesContext)

/** A host's switches, over those of the host around it. */
export function PaneFeaturesProvider({
    features,
    children,
}: {
    features?: Partial<PaneFeatures>
    children: ReactNode
}) {
    const parent = usePaneFeatures()
    const value = useMemo(() => (features ? {...parent, ...features} : parent), [parent, features])
    return <PaneFeaturesContext.Provider value={value}>{children}</PaneFeaturesContext.Provider>
}
