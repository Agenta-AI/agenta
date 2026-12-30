import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {lazyPaneContent, PaneViewHeader} from "@agenta/ui/pane"

import type {BuilderPanelProps} from "./BuilderPanel"
import {BuilderPanelLoading} from "./states/BuilderPanelLoading"
import {LazyBuilderComposer} from "./states/LazyBuilderComposer"

/** The Builder in its own chunk: no builder code loads until a pane shows it. */
export const LazyBuilderPanel = lazyPaneContent<BuilderPanelProps>({
    load: () => import("./BuilderPanel").then((m) => m.BuilderPanel),
    Loading: ({phone, onClose}) => (
        <BuilderPanelLoading phone={phone} onClose={onClose} composer={<LazyBuilderComposer />} />
    ),
    useFailedTitle: () => {
        const name = useT(builderAskCatalog)("builder.ask.pane")
        return useT(paneCatalog)("ui.pane.couldNotLoadNamed", {name})
    },
    // On a phone the chat draws the way back, so the error needs its own.
    FailedFrame: ({phone, onClose, children}) => {
        const t = useT(builderAskCatalog)
        return (
            <div className="flex h-full min-h-0 flex-col">
                {phone ? (
                    <PaneViewHeader
                        crumbs={[
                            {key: "builder", title: {kind: "text", text: t("builder.ask.pane")}},
                        ]}
                        onBack={onClose}
                    />
                ) : null}
                {children}
            </div>
        )
    },
})
