import {useT} from "@agenta/i18n"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {FieldSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody, lazyPaneContent} from "@agenta/ui/pane"

import type {AccessTabProps} from "./AccessTabBody"

const AccessTabLoading = () => {
    const t = useT(sharingCatalog)
    return (
        <PaneBody>
            <div
                role="status"
                aria-busy
                aria-label={t("entityUi.sharing.loading")}
                className="flex flex-col gap-4"
            >
                <FieldSkeleton control="scope" />
                <ListGroupSkeleton rows={1} label />
            </div>
        </PaneBody>
    )
}

/** Loaded when the tab first opens: it reads the agent's channels, whose code is large. */
export const AccessTab = lazyPaneContent<AccessTabProps>({
    load: () => import("./AccessTabBody").then((m) => m.AccessTabBody),
    Loading: AccessTabLoading,
    useFailedTitle: () => useT(sharingCatalog)("entityUi.sharing.loadError"),
})
