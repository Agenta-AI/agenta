import {createContext, useContext} from "react"

import type {BuilderSettingsSection} from "./SettingsTabRoot"

/** What the builder page's pane can show on request; null outside the builder page. */
export interface BuilderPaneApi {
    /** Opens the pane's Settings tab on Model providers, or on "Add a provider". */
    openModelProviders: (section?: BuilderSettingsSection) => void
    /**
     * For a chat link to an agent of this project, what opens it in its pane tab; null for any
     * other link, which stays the browser's.
     */
    openLink: (href: string) => (() => void) | null
    /** A view covers the tab on screen, or left it. */
    onViewOpen: (open: boolean) => void
}

export const BuilderPaneContext = createContext<BuilderPaneApi | null>(null)

export const useBuilderPane = (): BuilderPaneApi | null => useContext(BuilderPaneContext)
