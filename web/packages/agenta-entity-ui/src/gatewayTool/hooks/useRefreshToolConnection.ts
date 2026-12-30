import {useCallback} from "react"

import {
    fetchToolConnection,
    useToolConnectionActions,
    type ToolConnection,
} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import toolConnectionsCatalog from "@agenta/i18n/catalogs/entityUi.toolConnections"
import {usePaneToast} from "@agenta/ui/pane"

import {consentPopupFeatures} from "../../shared/consentPopupFeatures"
import {openToolAuthPopup} from "../utils/openToolAuthPopup"

const TOAST_ID = "connection-refresh"

/** The answer, or null once the person closed the blank window that waits for it. */
const answerWhileOpen = <T>(popup: Window, answer: Promise<T>): Promise<T | null> => {
    let poll: ReturnType<typeof setInterval>
    const closed = new Promise<null>((resolve) => {
        poll = setInterval(() => {
            if (popup.closed) resolve(null)
        }, 250)
    })
    return Promise.race([answer, closed]).finally(() => clearInterval(poll))
}

/**
 * Refreshes a connection: re-runs its provider sign-in when it needs one, else re-validates it.
 * Shared by the Settings integrations list and the agent's catalog.
 */
export function useRefreshToolConnection() {
    const {handleRefresh, invalidateConnections} = useToolConnectionActions()
    const toast = usePaneToast()
    const t = useT(toolConnectionsCatalog, commonCatalog)

    return useCallback(
        async function refresh(connection: ToolConnection): Promise<void> {
            const connectionId = connection.id
            if (!connectionId) return
            const refreshed = () => {
                invalidateConnections()
                toast.show({
                    id: TOAST_ID,
                    kind: "success",
                    text: t("entityUi.toolConnections.connectionRefreshed"),
                })
            }
            // An OAuth popup opens inside the click, before the await, so it is not blocked.
            const oauth = /oauth/i.test(String(connection.data?.auth_scheme ?? ""))
            const popup = oauth
                ? window.open("", "tools_oauth", consentPopupFeatures(window))
                : null
            try {
                const answer = handleRefresh(connectionId)
                const result = popup ? await answerWhileOpen(popup, answer) : await answer
                if (!result) return
                const redirectUrl = result.connection?.data?.redirect_url
                if (typeof redirectUrl !== "string" || !redirectUrl) {
                    popup?.close()
                    return refreshed()
                }
                openToolAuthPopup(
                    redirectUrl,
                    () => {
                        // The read checks the provider and stores whether the connection is valid.
                        void fetchToolConnection(connectionId)
                            .catch(() => undefined)
                            .then(refreshed)
                    },
                    toast,
                )
            } catch {
                popup?.close()
                toast.show({
                    id: TOAST_ID,
                    kind: "error",
                    text: t("entityUi.toolConnections.failedToRefresh"),
                    action: {label: t("common.retry"), onSelect: () => void refresh(connection)},
                })
            }
        },
        [handleRefresh, invalidateConnections, toast, t],
    )
}
