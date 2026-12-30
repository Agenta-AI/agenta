import {AgentPrivacySkeleton} from "@agenta/entity-ui/sharing"
import {useT} from "@agenta/i18n"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {PaneBody, PaneLoadView, lazyPaneContent} from "@agenta/ui/pane"

import type {AccessTabProps} from "./AccessTabBody"

const AccessTabLoading = () => {
    const t = useT(sharingCatalog)
    return (
        <PaneBody>
            <PaneLoadView
                load={{kind: "loading"}}
                label={t("entityUi.sharing.loading")}
                skeleton={<AgentPrivacySkeleton />}
            >
                {() => null}
            </PaneLoadView>
        </PaneBody>
    )
}

/** Loaded when the tab first opens: it reads the agent's channels, whose code is large. */
export const AccessTab = lazyPaneContent<AccessTabProps>({
    load: () => import("./AccessTabBody").then((m) => m.AccessTabBody),
    Loading: AccessTabLoading,
    useFailedTitle: () => useT(sharingCatalog)("entityUi.sharing.loadError"),
})
