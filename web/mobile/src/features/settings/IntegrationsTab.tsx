import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsIntegrationsCatalog from "@agenta/i18n/catalogs/settings.integrations"
import {GatewayToolsSection} from "@agenta/settings-ui"

import {useProjectPermission} from "../context/useProjectPermission"

import {ConfirmModalDialog} from "./ConfirmModalDialog"
import type {SettingsTabProps} from "./settingsTabProps"
import {useConfirmModal} from "./useConfirmModal"
import {useSettingsProjectGroup} from "./useSettingsProjectGroup"

/** Settings > Integrations; `edit_tools` decides whether connect asks "Who can use it". */
export const IntegrationsTab = ({workspaceId, projectId}: SettingsTabProps) => {
    const confirmDialog = useConfirmModal()
    const {projectCount} = useSettingsProjectGroup(workspaceId, projectId)
    const canEdit = useProjectPermission(projectId, "edit_tools")
    const t = useT(settingsIntegrationsCatalog, commonCatalog)
    // The shared section's defaults still say "tool" for oss/ee.
    const copy = useMemo(
        () => ({
            searchPlaceholder: t("settings.integrations.searchPlaceholder"),
        }),
        [t],
    )
    return (
        <>
            <GatewayToolsSection
                confirm={confirmDialog.confirm}
                copy={copy}
                projectCount={projectCount}
                canEdit={canEdit}
            />
            <ConfirmModalDialog dialog={confirmDialog} />
        </>
    )
}
