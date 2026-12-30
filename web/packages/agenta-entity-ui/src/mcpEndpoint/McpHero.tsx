import {
    hostnameLabel,
    type MCPEndpoint,
    type McpConnectionStatus,
} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import mcpPermissionsCatalog from "@agenta/i18n/catalogs/entityUi.mcpPermissions"
import {McpServerMark} from "@agenta/ui/agent-icon"
import {ItemHero} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {Badge, Button} from "@agenta/ui/ui"
import {ArrowClockwiseIcon} from "@phosphor-icons/react"

const STATUS_TEXT = {
    login_expired: "entityUi.mcpPermissions.signInExpired",
    not_signed_in: "common.notConnected",
    unreachable: "entityUi.mcpPermissions.unreachable",
} as const

export interface McpHeroProps {
    name: string
    endpoint: MCPEndpoint | undefined
    /** What the model sees before each tool name. */
    toolPrefix?: string
    /** Absent: this place does not use the project's sign-in. */
    status: McpConnectionStatus | undefined
    /** The server is missing or turned off, so it has no sign-in state to show. */
    needsSetup?: string
    /** Signs in again. Absent when the viewer cannot. */
    onReconnect?: () => void
}

/** The head of an MCP server's views: the server, and the one fix when it needs a sign-in. */
export function McpHero({
    name,
    endpoint,
    toolPrefix,
    status,
    needsSetup,
    onReconnect,
}: McpHeroProps) {
    const t = useT(mcpPermissionsCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const host = hostnameLabel(endpoint?.data.route.base_url ?? "")
    const problem = !needsSetup && status && status !== "connected" ? status : null
    const badge = needsSetup ?? (problem ? t(STATUS_TEXT[problem]) : null)
    // The phone's header has the name already.
    if (phone && !badge) return null
    return (
        <ItemHero
            mark={<McpServerMark size={40} />}
            title={name}
            meta={
                host || toolPrefix ? (
                    <span className="block truncate">
                        {host}
                        {host && toolPrefix ? " · " : null}
                        {toolPrefix ? <span className="font-mono">{toolPrefix}_</span> : null}
                    </span>
                ) : undefined
            }
            status={badge ? <Badge variant="warning">{badge}</Badge> : null}
            actions={
                problem && onReconnect ? (
                    <Button variant="outline" size="sm" onClick={onReconnect}>
                        {problem === "not_signed_in" ? (
                            t("common.connect")
                        ) : (
                            <>
                                <ArrowClockwiseIcon data-icon="inline-start" />
                                {t("common.reconnect")}
                            </>
                        )}
                    </Button>
                ) : null
            }
        />
    )
}
