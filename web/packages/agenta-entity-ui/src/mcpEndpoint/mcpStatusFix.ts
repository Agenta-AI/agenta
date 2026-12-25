import type {McpConnectionStatus} from "@agenta/entities/mcpEndpoint"
import type {CatalogKey} from "@agenta/i18n"
import type mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import type needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"

type Key = CatalogKey<typeof mcpViewsCatalog | typeof needsSetupCatalog>

/** What is wrong with a server that is not connected, and the button that fixes it. */
export const MCP_STATUS_FIX: Record<
    Exclude<McpConnectionStatus, "connected">,
    {reason: Key; action: Key}
> = {
    login_expired: {
        reason: "entityUi.needsSetup.reasonSignInExpired",
        action: "entityUi.needsSetup.actionReconnect",
    },
    not_signed_in: {
        reason: "entityUi.mcpViews.fixNotSetUp",
        action: "entityUi.needsSetup.actionSetUp",
    },
    unreachable: {
        reason: "entityUi.mcpViews.fixDidNotConnect",
        action: "entityUi.needsSetup.actionReconnect",
    },
}
