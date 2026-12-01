import {McpServersSection} from "@agenta/settings-ui"

import {useProjectPermission} from "../context/useProjectPermission"

import {ConfirmModalDialog} from "./ConfirmModalDialog"
import type {SettingsTabProps} from "./settingsTabProps"
import {useConfirmModal} from "./useConfirmModal"

/** Settings > MCPs; writes follow `edit_mcp_endpoints`, tools `use_mcp_endpoints`, a sign-in neither. */
export const McpServersTab = ({projectId}: SettingsTabProps) => {
    const confirmDialog = useConfirmModal()
    const canEdit = useProjectPermission(projectId, "edit_mcp_endpoints")
    const canListTools = useProjectPermission(projectId, "use_mcp_endpoints")
    return (
        <>
            <McpServersSection
                confirm={confirmDialog.confirm}
                readOnly={!canEdit}
                canListTools={canListTools}
            />
            <ConfirmModalDialog dialog={confirmDialog} />
        </>
    )
}
