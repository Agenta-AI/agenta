import {memo} from "react"

import type {SettingsTabKey} from "@agenta/settings"

import {SETTINGS_TAB_COMPONENTS} from "./settingsTabRegistry"
import {SettingsViewPane} from "./SettingsViewPane"

/** The open tab's body. Memoized so a route or theme change elsewhere does not re-render it. */
export const SettingsTabContent = memo(function SettingsTabContent({
    tab,
    title,
    workspaceId,
    projectId,
}: {
    tab: SettingsTabKey
    /** The tab's name, the first crumb of a view that opens in the right pane. */
    title: string
    workspaceId: string
    projectId: string
}) {
    const Tab = SETTINGS_TAB_COMPONENTS[tab]
    return Tab ? (
        <SettingsViewPane key={tab} title={title}>
            <Tab workspaceId={workspaceId} projectId={projectId} />
        </SettingsViewPane>
    ) : null
})
