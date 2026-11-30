import {createContext, useContext} from "react"

/** What the builder page's pane can show on request; null outside the builder page. */
export interface BuilderPaneApi {
    /** Opens the pane's Settings tab on Model providers. */
    openModelProviders: () => void
}

export const BuilderPaneContext = createContext<BuilderPaneApi | null>(null)

export const useBuilderPane = (): BuilderPaneApi | null => useContext(BuilderPaneContext)
