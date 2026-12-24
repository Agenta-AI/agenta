import type {PaneFeatures} from "@agenta/ui/pane"

/** The hosts of the pane. */
type PaneHost = "playground" | "builderPage" | "rightPane" | "agentPage"

/** What each host turns off. A switch that is not named keeps its default (on). */
export const PANE_FEATURES: Record<PaneHost, Partial<PaneFeatures>> = {
    playground: {},
    builderPage: {},
    rightPane: {},
    agentPage: {},
}
