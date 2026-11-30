import type {MutableRefObject} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {DrawerViewChrome, ViewStackHost} from "@agenta/ui/view-stack"

import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {SettingsTabRoot, type BuilderSettingsSection} from "./SettingsTabRoot"

/** The Settings tab: the builder settings list in its own view stack. */
export const SettingsTabContent = ({
    guardRef,
    request,
    onRequestDone,
}: {
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    request: BuilderSettingsSection | null
    onRequestDone: () => void
}) => {
    const t = useT(builderPageCatalog)
    return (
        <ViewStackHost chrome={DrawerViewChrome} rootTitle={t("builder.page.kindSettings")}>
            <PageViewStackGuard guardRef={guardRef} />
            <SettingsTabRoot request={request} onRequestDone={onRequestDone} />
        </ViewStackHost>
    )
}
