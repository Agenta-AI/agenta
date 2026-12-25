/**
 * One MCP server as a source for `ToolPermissionBody`: its tool list, its presets and its writes.
 *
 * `toGatewayPermissions` and `fromGatewayPermissions` translate the saved shape, where `inherit` is
 * the absence of a value. Nothing here resolves a permission: the runner is the only place that does.
 */
import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import type {AccountSource} from "@agenta/entities/accountChoice"
import {
    askWritesPolicy,
    fromGatewayPermissions,
    gatewayRefusalCode,
    gatewayRefusalMessage,
    gatewayRefusalStatus,
    isToolHidden,
    listMcpTools,
    toCatalogTools,
    toGatewayPermissions,
    toolPermissions,
    type McpServerPolicy,
    type McpToolSummary,
} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import mcpPermissionsCatalog from "@agenta/i18n/catalogs/entityUi.mcpPermissions"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import type {PermissionPolicyOption} from "../DrillInView/SchemaControls/agentTemplate/PermissionPolicySelect"
import type {
    PermissionPresetSource,
    ToolCatalog,
    ToolPermissionBodyProps,
} from "../DrillInView/SchemaControls/agentTemplate/ToolPermissionBody"
import {
    TOOL_PERMISSION_OPTIONS,
    withStaleTools,
    type CatalogToolInfo,
    type PermissionPresetValue,
} from "../DrillInView/SchemaControls/integrationPolicy"
import type {
    GatewayConnectionPermissions,
    GatewayPermission,
} from "../DrillInView/SchemaControls/toolUtils"

import {MCP_PRESETS, PRESET_PERMISSION, readMcpPreset} from "./mcpPresets"

export type ToolListFailure =
    /** The sign-in is missing or refused; the head of the view fixes it. */
    | {reason: "needs_sign_in"}
    | {reason: "no_access"}
    /** Asking again gives the same answer. */
    | {reason: "refused"; status: number; message: string}
    | {reason: "no_answer"}

/** What a failed read of the tool list means for the person. */
export const toolListFailure = (error: unknown): ToolListFailure => {
    const code = gatewayRefusalCode(error)
    const status = gatewayRefusalStatus(error)
    if (code === "auth_required") return {reason: "needs_sign_in"}
    if (status === 403 && code !== "endpoint_inactive") return {reason: "no_access"}
    const message = gatewayRefusalMessage(error)
    const canPass = status === null || status >= 500 || status === 408 || status === 429
    return canPass || code === "upstream_error" || !message
        ? {reason: "no_answer"}
        : {reason: "refused", status, message}
}

type ToolList =
    | {status: "unread"}
    | {status: "loading"}
    | {status: "ready"; tools: McpToolSummary[]}
    | {status: "failed"; failure: ToolListFailure}

export interface McpPermissionSourceInput {
    /** The connection whose tools these are. */
    slug: string | undefined
    policy: McpServerPolicy
    onChange: (policy: McpServerPolicy) => void
    /** The last known number of tools. */
    cachedToolCount?: number | null
    /** False when no sign-in can read the list: no list and no error show. */
    listTools?: boolean
    /**
     * Whose sign-in reads the list, the project's ("agent") or the viewer's own ("user"). It is
     * not the item's account source: a "user" item reads with the project's while there is one.
     */
    accountSource?: AccountSource
}

/** A rule for a tool that the server's filter hides. The API refuses the whole policy for it. */
export interface HiddenToolRule {
    tool: string
    permission: GatewayPermission
    remove: () => void
}

export interface McpPermissionSource extends Pick<
    ToolPermissionBodyProps,
    "catalog" | "presets" | "valueOf" | "onChangeTool" | "optionsOf" | "staleLabel"
> {
    hiddenRules: HiddenToolRule[]
    /** The list was refused for its sign-in, whatever the connection says about itself. */
    needsSignIn: boolean
}

export function useMcpPermissionSource({
    slug,
    policy,
    onChange,
    cachedToolCount,
    listTools = true,
    accountSource = "agent",
}: McpPermissionSourceInput): McpPermissionSource {
    const t = useT(mcpPermissionsCatalog)
    const projectId = useAtomValue(projectIdAtom) ?? undefined
    const readable = listTools && Boolean(slug)
    const [list, setList] = useState<ToolList>({status: readable ? "loading" : "unread"})

    // Only the newest read may answer: an older one can belong to another connection or sign-in.
    const latestRead = useRef<object | null>(null)
    const load = useCallback(async () => {
        const read = {}
        latestRead.current = read
        if (!slug || !listTools) {
            setList({status: "unread"})
            return
        }
        setList({status: "loading"})
        try {
            const tools = await listMcpTools(slug, projectId, {accountSource})
            if (latestRead.current === read) setList({status: "ready", tools})
        } catch (error) {
            if (latestRead.current !== read) return
            console.warn("[mcp] the tool list could not be read", error)
            setList({status: "failed", failure: toolListFailure(error)})
        }
    }, [accountSource, listTools, projectId, slug])
    useEffect(() => {
        void load()
        return () => {
            latestRead.current = null
        }
    }, [load])

    const permissions = useMemo(() => toGatewayPermissions(policy), [policy])
    // A preset pick and a per-tool change write through the one adapter.
    const write = useCallback(
        (next: GatewayConnectionPermissions) => onChange(fromGatewayPermissions(next, policy)),
        [onChange, policy],
    )
    const onChangeTool = useCallback(
        (toolKey: string, permission: GatewayPermission) => {
            const {[toolKey]: _previous, ...tools} = permissions.tools
            // An absent entry is "inherit" on this wire.
            write({
                ...permissions,
                tools: permission === "inherit" ? tools : {...tools, [toolKey]: permission},
            })
        },
        [permissions, write],
    )
    const valueOf = useCallback(
        (tool: CatalogToolInfo): GatewayPermission => permissions.tools[tool.key] ?? "inherit",
        [permissions],
    )

    const offered = useMemo(
        () => (list.status === "ready" ? toCatalogTools(list.tools) : null),
        [list],
    )
    // The preset that names the read-only tools needs the list.
    const readOnlyNames = useMemo(
        () => offered && offered.filter((tool) => tool.readOnly === true).map((tool) => tool.key),
        [offered],
    )
    const presets = useMemo<PermissionPresetSource>(() => {
        const {preset, overrideCount} = readMcpPreset(policy, {
            names: readOnlyNames,
            arriving: list.status === "loading",
        })
        return {
            options: MCP_PRESETS.map((option) =>
                option.value === "ask_writes" && readOnlyNames === null
                    ? {...option, disabled: true}
                    : option,
            ),
            value: preset ?? "custom",
            overrideCount,
            pending: preset === null,
            onPick: (picked: PermissionPresetValue) => {
                if (picked === "ask_writes") {
                    onChange(askWritesPolicy(readOnlyNames ?? [], policy))
                    return
                }
                const value = PRESET_PERMISSION[picked]
                if (value) write({default: value, tools: {}})
            },
        }
    }, [list.status, onChange, policy, readOnlyNames, write])

    const failure = list.status === "failed" ? list.failure : null
    const catalog = ((): ToolCatalog => {
        switch (list.status) {
            case "unread":
                return {kind: "unread"}
            case "loading":
                return {kind: "loading", count: cachedToolCount ?? undefined}
            case "ready":
                return {
                    kind: "ready",
                    tools: withStaleTools(offered ?? [], permissions).filter(
                        (tool) => !isToolHidden(policy, tool.key),
                    ),
                    empty: {
                        title: t("entityUi.mcpPermissions.noToolsYet"),
                        description: t("entityUi.mcpPermissions.noToolsYetBody"),
                    },
                }
            case "failed":
                switch (list.failure.reason) {
                    case "needs_sign_in":
                        return {kind: "unread"}
                    case "no_access":
                        return {kind: "failed", message: t("entityUi.mcpPermissions.noAccess")}
                    case "refused":
                        return {
                            kind: "failed",
                            message: t("entityUi.mcpPermissions.refused", {
                                status: list.failure.status,
                                message: list.failure.message,
                            }),
                        }
                    case "no_answer":
                        return {
                            kind: "failed",
                            message: t("entityUi.mcpPermissions.notAnswering"),
                            onRetry: () => void load(),
                        }
                }
        }
    })()

    const toolOptions: PermissionPolicyOption[] = TOOL_PERMISSION_OPTIONS.map((option) =>
        option.value === "inherit"
            ? {
                  value: option.value,
                  title: option.title,
                  help: t("entityUi.mcpPermissions.toolInheritHelp"),
              }
            : option,
    )

    return {
        catalog,
        presets,
        valueOf,
        onChangeTool,
        optionsOf: () => toolOptions,
        staleLabel: t("entityUi.mcpPermissions.noLongerOffered"),
        hiddenRules: Object.keys(toolPermissions(policy))
            .filter((tool) => isToolHidden(policy, tool))
            .sort()
            .map((tool) => ({
                tool,
                permission: permissions.tools[tool] ?? "inherit",
                remove: () => onChangeTool(tool, "inherit"),
            })),
        needsSignIn: failure?.reason === "needs_sign_in",
    }
}
