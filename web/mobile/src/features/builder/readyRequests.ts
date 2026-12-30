import type {CatalogKey} from "@agenta/i18n"
import type builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"

type PanelKey = CatalogKey<typeof builderPanelCatalog>

/**
 * A ready request of a new chat in the panel: its title and the request it puts in the
 * composer. The request names the agent of the panel as `{{agent}}`.
 */
interface ReadyRequest {
    title: PanelKey
    request: PanelKey
}

/** The ready requests of a new chat in the panel, in their order on screen. */
export const READY_REQUESTS: readonly ReadyRequest[] = [
    {
        title: "builder.panel.suggest",
        request: "builder.panel.suggestRequest",
    },
    {
        title: "builder.panel.check",
        request: "builder.panel.checkRequest",
    },
    {
        title: "builder.panel.optimize",
        request: "builder.panel.optimizeRequest",
    },
    {
        title: "builder.panel.explain",
        request: "builder.panel.explainRequest",
    },
]
