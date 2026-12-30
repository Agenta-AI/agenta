import {createContext, useContext} from "react"

import type {OpenAgent} from "./openAgent"
import type {BuilderSettingsSection} from "./SettingsTabRoot"

/** What the builder page's pane can show on request; null outside the builder page. */
export interface BuilderPaneApi {
    /** Opens the pane's Settings tab on Model providers, or on "Add a provider". */
    openModelProviders: (section?: BuilderSettingsSection) => void
    /** Shows an agent in its pane tab. */
    openAgent: OpenAgent
    /** A view covers the tab on screen, or left it. */
    onViewOpen: (open: boolean) => void
    /** The revision an agent tab edits: the page says when a save of it fails, also behind another tab. */
    onRevisionHeld: (revisionId: string) => void
}

export const BuilderPaneContext = createContext<BuilderPaneApi | null>(null)

export const useBuilderPane = (): BuilderPaneApi | null => useContext(BuilderPaneContext)
