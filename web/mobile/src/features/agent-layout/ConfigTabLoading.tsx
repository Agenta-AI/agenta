import {AgentPrivacySkeleton} from "@agenta/entity-ui/sharing"
import {useT} from "@agenta/i18n"
import chatMobileConfigCatalog from "@agenta/i18n/catalogs/chat.mobileConfig"
import {SettingsCatalogSkeleton} from "@agenta/settings-ui"
import {AgentSectionsSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"

import type {ConfigTab} from "./agentPanelState"

/** A tab of the Configuration content while its code loads, in the shape of its own rows. */
export const ConfigTabLoading = ({tab}: {tab: ConfigTab}) => {
    const t = useT(chatMobileConfigCatalog)
    return (
        <PaneBody>
            <div
                role="status"
                aria-busy
                aria-label={t("chat.mobileConfig.loadingConfiguration")}
                className="flex min-w-0 flex-col gap-4"
            >
                <TabSkeleton tab={tab} />
            </div>
        </PaneBody>
    )
}

const TabSkeleton = ({tab}: {tab: ConfigTab}) => {
    const phone = useIsPanePhone()
    switch (tab) {
        case "agent":
            return <AgentSectionsSkeleton layout={phone ? "rows" : "groups"} />
        case "automations":
            return (
                <>
                    <ListGroupSkeleton rows={2} lines={2} label="add" />
                    <ListGroupSkeleton rows={2} lines={2} label="add" />
                </>
            )
        case "channels":
            return <SettingsCatalogSkeleton rows={5} list />
        case "access":
            return <AgentPrivacySkeleton />
    }
}
