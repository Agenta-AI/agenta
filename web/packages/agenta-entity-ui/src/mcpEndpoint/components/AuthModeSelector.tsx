/** How the connection authenticates. The probe only suggests a mode; the person can pick another. */
import type {MCPAuthMode} from "@agenta/entities/mcpEndpoint"
import {useT, type CatalogKey} from "@agenta/i18n"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import {Segmented} from "@agenta/ui/composed"
import {Badge, Field} from "@agenta/ui/ui"

type McpConnectKey = CatalogKey<typeof mcpConnectCatalog>

/** Catalog keys; translate with the `entityUi.mcpConnect` catalog where the label renders. */
export const MCP_AUTH_MODE_LABEL: Record<MCPAuthMode, McpConnectKey> = {
    none: "entityUi.mcpConnect.authNone",
    api_key: "entityUi.mcpConnect.authApiKey",
    oauth: "entityUi.mcpConnect.authOauth",
}

const ORDER: MCPAuthMode[] = ["oauth", "api_key", "none"]

/** Said when the choice moves away from what the probe found, to say why one might. */
const AWAY_FROM_DETECTED: Partial<Record<MCPAuthMode, McpConnectKey>> = {
    oauth: "entityUi.mcpConnect.awayFromOauth",
    none: "entityUi.mcpConnect.awayFromNone",
}

const OAUTH_UNAVAILABLE: McpConnectKey = "entityUi.mcpConnect.oauthUnavailable"

export interface AuthModeSelectorProps {
    value: MCPAuthMode
    /** What the probe found. Null where nothing was probed, as on a reconnect. */
    detected: MCPAuthMode | null
    /** Consent needs the metadata the probe read, so OAuth is offered only where it found it. */
    oauthSelectable: boolean
    disabled?: boolean
    onChange: (mode: MCPAuthMode) => void
}

export const AuthModeSelector = ({
    value,
    detected,
    oauthSelectable,
    disabled,
    onChange,
}: AuthModeSelectorProps) => {
    const t = useT(mcpConnectCatalog)
    const hints = [
        detected && value !== detected ? AWAY_FROM_DETECTED[detected] : null,
        oauthSelectable ? null : OAUTH_UNAVAILABLE,
    ].filter((key): key is McpConnectKey => Boolean(key))

    return (
        <div className="flex flex-col gap-1" data-testid="mcp-auth-mode">
            <Field label={t("entityUi.mcpConnect.authentication")}>
                <Segmented
                    aria-label={t("entityUi.mcpConnect.authentication")}
                    size="sm"
                    block
                    value={value}
                    disabled={disabled}
                    onChange={(next) => {
                        const mode = ORDER.find((choice) => choice === next)
                        if (mode && mode !== value) onChange(mode)
                    }}
                    options={ORDER.map((mode) => ({
                        value: mode,
                        className: "basis-auto font-medium disabled:opacity-60",
                        // Why OAuth is off stands under the control.
                        disabled: mode === "oauth" && !oauthSelectable,
                        label: (
                            <span className="flex items-center gap-1.5">
                                {t(MCP_AUTH_MODE_LABEL[mode])}
                                {mode === detected ? (
                                    <Badge variant="info">
                                        {t("entityUi.mcpConnect.detected")}
                                    </Badge>
                                ) : null}
                            </span>
                        ),
                    }))}
                />
            </Field>
            {hints.length ? (
                <p className="m-0 text-meta text-muted-foreground">
                    {hints.map((key) => t(key)).join(" ")}
                </p>
            ) : null}
        </div>
    )
}
