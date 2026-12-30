import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {lazyPaneContent} from "@agenta/ui/pane"

import {ConfigPaneLoading} from "../chat/states/ConfigPaneLoading"

import type {ConfigurationContentProps} from "./ConfigurationContent"
import {PanelPhoneHeader} from "./PanelPhoneHeader"

/** Loads on first use, so the session page does not carry it. */
export const LazyConfigurationContent = lazyPaneContent<ConfigurationContentProps>({
    load: () => import("./ConfigurationContent").then((m) => m.ConfigurationContent),
    Loading: ConfigPaneLoading,
    useFailedTitle: () => {
        const name = useT(agentLayoutHeaderCatalog)("agentLayout.header.configuration")
        return useT(paneCatalog)("ui.pane.couldNotLoadNamed", {name})
    },
    FailedFrame: ({children}) => {
        const t = useT(agentLayoutHeaderCatalog)
        return (
            <div className="flex h-full min-h-0 flex-col">
                <PanelPhoneHeader title={t("agentLayout.header.configuration")} />
                {children}
            </div>
        )
    },
})
