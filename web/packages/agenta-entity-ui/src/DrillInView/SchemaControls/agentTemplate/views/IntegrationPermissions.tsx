import {useCallback, useMemo} from "react"

import {useToolIntegrationCatalog} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import permissionDrawerCatalog from "@agenta/i18n/catalogs/entityUi.permissionDrawer"

import {
    INTEGRATION_PRESETS,
    presetPermissions,
    readIntegrationPreset,
    shownToolPermission,
    withStaleTools,
    type CatalogToolInfo,
} from "../../integrationPolicy"
import type {
    GatewayConnectionPermissions,
    GatewayConnectionTarget,
    GatewayPermission,
} from "../../toolUtils"
import {ToolPermissionBody, type ToolCatalog} from "../ToolPermissionBody"

/** What the agent may do with one app: its whole tool catalog, and the saved policy. */
export function IntegrationPermissions({
    target,
    appName,
    permissions,
    onChange,
    onChangeTool,
    disabled,
}: {
    target: GatewayConnectionTarget
    appName: string
    permissions: GatewayConnectionPermissions
    /** Writes the whole policy (a preset). */
    onChange: (next: GatewayConnectionPermissions) => void
    onChangeTool: (toolKey: string, permission: GatewayPermission) => void
    disabled: boolean
}) {
    const t = useT(permissionDrawerCatalog)
    const {actions, isLoading, error, isFetching, refetch} = useToolIntegrationCatalog(
        target.integration,
    )
    const offered = useMemo<CatalogToolInfo[]>(() => {
        const byKey = new Map<string, CatalogToolInfo>()
        for (const action of actions) {
            if (!action.key || byKey.has(action.key)) continue
            byKey.set(action.key, {
                key: action.key,
                name: action.name ?? undefined,
                description: action.description ?? undefined,
                readOnly: action.read_only ?? undefined,
            })
        }
        return [...byKey.values()]
    }, [actions])
    const tools = useMemo(() => withStaleTools(offered, permissions), [offered, permissions])
    const catalog: ToolCatalog = isLoading
        ? {kind: "loading"}
        : error
          ? {
                kind: "failed",
                message: t("entityUi.permissionDrawer.toolsNotLoaded"),
                onRetry: () => void refetch(),
                retrying: isFetching,
            }
          : {
                kind: "ready",
                tools,
                empty: {
                    title: t("entityUi.permissionDrawer.noTools"),
                    description: t("entityUi.permissionDrawer.noToolsListed", {
                        integration: appName,
                    }),
                },
            }
    const {preset, overrideCount} = readIntegrationPreset(permissions)
    const valueOf = useCallback(
        (tool: CatalogToolInfo) => shownToolPermission(permissions, tool),
        [permissions],
    )
    return (
        <ToolPermissionBody
            catalog={catalog}
            presets={{
                options: INTEGRATION_PRESETS.map((option) => ({
                    value: option.value,
                    label: option.label,
                    help: option.help,
                    disabled: option.value === "custom",
                    separatorBefore: option.value === "custom",
                })),
                value: preset,
                overrideCount,
                onPick: (picked) => onChange(presetPermissions(picked, permissions)),
            }}
            valueOf={valueOf}
            onChangeTool={onChangeTool}
            disabled={disabled}
        />
    )
}
