import {createContext, useContext} from "react"

import type {BuilderSettingsSection} from "./SettingsTabRoot"

/** What the builder page's pane can show on request; null outside the builder page. */
export interface BuilderPaneApi {
    /** Opens the pane's Settings tab on Model providers, or on "Add a provider". */
    openModelProviders: (section?: BuilderSettingsSection) => void
}

export const BuilderPaneContext = createContext<BuilderPaneApi | null>(null)

export const useBuilderPane = (): BuilderPaneApi | null => useContext(BuilderPaneContext)
