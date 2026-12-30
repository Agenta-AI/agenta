/**
 * ToolSelectorPopover
 *
 * Dropdown for selecting tools to add to a prompt configuration.
 * Supports:
 * - Built-in tools (OpenAI / Anthropic / Google Gemini)
 * - Third-party gateway tools (connections + actions) when injected by OSS
 * - Custom inline function tools
 */

import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
    type RefObject,
} from "react"

import type {GatewayToolsBridge} from "@agenta/editor/drill-in"
import {useDrillInUI} from "@agenta/editor/drill-in"
import {createT, useT} from "@agenta/i18n"
import toolSelectorCatalog from "@agenta/i18n/catalogs/entityUi.toolSelector"
import {EmptyState, InputAffix} from "@agenta/ui/composed"
import {
    CaretRightIcon as CaretRight,
    CheckIcon as Check,
    GraphIcon,
    MagnifyingGlassIcon as MagnifyingGlass,
    WrenchIcon as Wrench,
} from "@agenta/ui/icons"
import {getProviderIcon} from "@agenta/ui/select-llm-provider"
import {Button, GlideList, Popover, PopoverContent, PopoverTrigger, Spinner} from "@agenta/ui/ui"
import {Code, Plugs, Plus} from "@phosphor-icons/react"
import clsx from "clsx"

import {TOOL_PROVIDERS_META, TOOL_SPECS, type ToolObj} from "./toolUtils"

const tNow = createT(toolSelectorCatalog)

// ============================================================================
// TYPES
// ============================================================================

interface ProviderToolItem {
    providerKey: string
    providerLabel: string
    toolCode: string
    toolLabel: string
    payloads: Record<string, unknown>[]
}

interface BuiltinProviderGroup {
    providerKey: string
    providerLabel: string
    tools: ProviderToolItem[]
}

type ActivePane =
    | {kind: "builtin"; providerKey: string}
    | {kind: "connection"; connectionId: string}
    | null

export interface ToolSelectionMeta {
    source: "builtin" | "custom" | "gateway"
    provider?: string
    providerLabel?: string
    toolCode?: string
    toolLabel?: string
    integrationKey?: string
    connectionSlug?: string
    /**
     * Open the tool config editor instead of adding immediately (append on Save). Set when a
     * gateway action's input schema couldn't be resolved, so the user defines the parameters in
     * the editor rather than getting a silent schema-less tool. Transient — not persisted.
     */
    needsConfig?: boolean
}

export interface ToolSelectorPopoverProps {
    /** Called when a tool is selected (either builtin, gateway, or custom) */
    onAddTool: (tool: ToolObj, meta?: ToolSelectionMeta) => void
    /** Remove function tool by name (used for custom/gateway toggle) */
    onRemoveTool?: (toolName: string) => void
    /** Remove a builtin tool payload (used for builtin toggle) */
    onRemoveBuiltinTool?: (tool: ToolObj) => void
    /** Selected function tool names for checkmarks (gateway/custom) */
    selectedToolNames?: Set<string>
    /** Current tools for builtin payload match + checkmark */
    selectedTools?: ToolObj[]
    /** Whether the control is disabled */
    disabled?: boolean
    /** Optional renderer for provider icons */
    renderProviderIcon?: (providerKey: string) => ReactNode
    /** Number of existing tools (for naming new custom tools) */
    existingToolCount?: number
    /** Optional gateway tools bridge (typically from DrillInUIContext) */
    gatewayTools?: GatewayToolsBridge
    /** Custom trigger element. Defaults to an outlined "Tool" button (e.g. a compact icon button
     * when hosted in a section header). */
    trigger?: ReactNode
    /** When provided, the "Reference a workflow" section shows and its `+` calls this (the host opens
     * a workflow-selector drawer). Without it the section is hidden. */
    onReferenceWorkflow?: () => void
    /** Start open (forced-open parity stories / initial-open UX). */
    defaultOpen?: boolean
    /** Portal target for the panel; defaults to document.body. Pass an element to render inline
     * (inside a modal/scroll container, or a forced-open parity story). */
    container?: HTMLElement | null
}

// ============================================================================
// HELPERS
// ============================================================================

function formatToolLabel(code: string): string {
    return code
        .split("_")
        .filter(Boolean)
        .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
        .join(" ")
}

function buildProviderToolList(): ProviderToolItem[] {
    const items: ProviderToolItem[] = []
    for (const [providerKey, tools] of Object.entries(TOOL_SPECS)) {
        const providerMeta = TOOL_PROVIDERS_META[providerKey]
        const providerLabel = providerMeta?.label ?? providerKey
        for (const [toolCode, payloads] of Object.entries(tools)) {
            items.push({
                providerKey,
                providerLabel,
                toolCode,
                toolLabel: formatToolLabel(toolCode),
                payloads,
            })
        }
    }
    return items
}

function groupByProvider(items: ProviderToolItem[]): BuiltinProviderGroup[] {
    const groups: Record<string, {providerLabel: string; tools: ProviderToolItem[]}> = {}
    for (const item of items) {
        if (!groups[item.providerKey]) {
            groups[item.providerKey] = {providerLabel: item.providerLabel, tools: []}
        }
        groups[item.providerKey].tools.push(item)
    }
    return Object.entries(groups).map(([providerKey, group]) => ({
        providerKey,
        providerLabel: group.providerLabel,
        tools: group.tools,
    }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function matchesToolPayload(toolObj: ToolObj, payload: Record<string, unknown>): boolean {
    if (!isRecord(toolObj)) return false
    if (typeof payload.type === "string" && toolObj.type === payload.type) return true
    if (typeof payload.name === "string" && toolObj.name === payload.name) return true

    const payloadKeys = Object.keys(payload)
    if (
        payloadKeys.length === 1 &&
        payloadKeys[0] !== "type" &&
        payloadKeys[0] !== "name" &&
        payloadKeys[0] in toolObj
    ) {
        return true
    }

    return false
}

function normalizeFunctionParametersSchema(inputs: unknown): Record<string, unknown> {
    if (!isRecord(inputs)) {
        return {
            type: "object",
            properties: {},
            required: [],
            additionalProperties: false,
        }
    }

    const schema = {...inputs}
    if (schema.type !== "object") schema.type = "object"
    if (!isRecord(schema.properties)) schema.properties = {}
    if (!Array.isArray(schema.required)) schema.required = []
    if (typeof schema.additionalProperties !== "boolean") {
        schema.additionalProperties = false
    }
    return schema
}

function buildInlineFunctionTool(_existingToolCount: number): ToolObj {
    return {
        type: "function",
        function: {
            name: "get_weather",
            description: "Get current weather",
            parameters: {
                type: "object",
                properties: {
                    location: {
                        type: "string",
                        description: "City name",
                    },
                },
                required: ["location"],
                additionalProperties: false,
            },
        },
    }
}

export function shouldCloseToolSelectorAfterAdd(meta?: ToolSelectionMeta): boolean {
    return meta?.source !== "gateway"
}

const ALL_PROVIDER_TOOLS = buildProviderToolList()
const BUILTIN_PROVIDER_GROUPS = groupByProvider(ALL_PROVIDER_TOOLS)
const EMPTY_SET = new Set<string>()

// ============================================================================
// COMPONENT HELPERS
// ============================================================================

function defaultRenderProviderIcon(providerKey: string): ReactNode {
    const Icon = getProviderIcon(providerKey)
    if (!Icon) return null
    return <Icon className="w-4 h-4" />
}

function SectionHeader({icon, title, right}: {icon: ReactNode; title: string; right?: ReactNode}) {
    return (
        <div className="flex items-center justify-between px-2 py-1">
            <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-muted-foreground flex items-center">{icon}</span>
                <span className="text-meta font-medium text-muted-foreground">{title}</span>
            </div>
            {right}
        </div>
    )
}

function HoverableRow({
    active,
    onMouseEnter,
    left,
    right,
    onClick,
}: {
    active?: boolean
    onMouseEnter?: () => void
    left: ReactNode
    right?: ReactNode
    onClick?: () => void
}) {
    return (
        <button
            type="button"
            onMouseEnter={onMouseEnter}
            onFocus={onMouseEnter}
            onClick={onClick}
            data-selected-row={active || undefined}
            className={clsx(
                "ag-menu-row relative w-full border-none bg-transparent [font:inherit] text-left cursor-pointer",
                "flex items-center gap-2 px-2 py-1.5 rounded-sm focus-ring-inset",
            )}
        >
            <div className="min-w-0 flex-1">{left}</div>
            {right}
        </button>
    )
}

function GatewayConnectionRowWithHook({
    connection,
    active,
    onHover,
    useIntegrationInfo,
}: {
    connection: NonNullable<GatewayToolsBridge>["connections"][number]
    active: boolean
    onHover: () => void
    useIntegrationInfo: NonNullable<NonNullable<GatewayToolsBridge>["useIntegrationInfo"]>
}) {
    const info = useIntegrationInfo(connection.integration_key)
    const label = info.name || connection.integration_key.replace(/_/g, " ")

    return (
        <HoverableRow
            active={active}
            onMouseEnter={onHover}
            left={
                <div className="flex items-center gap-2 min-w-0">
                    {info.logo ? (
                        <img
                            src={info.logo}
                            alt={label}
                            className="w-4 h-4 rounded object-contain shrink-0"
                        />
                    ) : (
                        <div className="w-4 h-4 rounded-sm bg-secondary shrink-0" />
                    )}
                    <div className="min-w-0 flex flex-col leading-tight">
                        <span className="text-meta truncate">{label}</span>
                        <span className="text-meta text-muted-foreground truncate">
                            {connection.slug}
                        </span>
                    </div>
                </div>
            }
            right={<CaretRight size={12} className="text-muted-foreground shrink-0" />}
        />
    )
}

function GatewayConnectionRowFallback({
    connection,
    active,
    onHover,
    renderIntegrationInfo,
}: {
    connection: NonNullable<GatewayToolsBridge>["connections"][number]
    active: boolean
    onHover: () => void
    renderIntegrationInfo?: NonNullable<GatewayToolsBridge>["renderIntegrationInfo"]
}) {
    const info = renderIntegrationInfo?.(connection.integration_key) ?? null
    const label = info?.name || connection.integration_key.replace(/_/g, " ")

    return (
        <HoverableRow
            active={active}
            onMouseEnter={onHover}
            left={
                <div className="flex items-center gap-2 min-w-0">
                    {info?.logo ? (
                        <img
                            src={info.logo}
                            alt={label}
                            className="w-4 h-4 rounded object-contain shrink-0"
                        />
                    ) : (
                        <div className="w-4 h-4 rounded-sm bg-secondary shrink-0" />
                    )}
                    <div className="min-w-0 flex flex-col leading-tight">
                        <span className="text-meta truncate">{label}</span>
                        <span className="text-meta text-muted-foreground truncate">
                            {connection.slug}
                        </span>
                    </div>
                </div>
            }
            right={<CaretRight size={12} className="text-muted-foreground shrink-0" />}
        />
    )
}

function VisibilitySentinel({
    rootRef,
    enabled,
    onVisible,
}: {
    rootRef: RefObject<HTMLDivElement | null>
    enabled: boolean
    onVisible: () => void
}) {
    const ref = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!enabled) return
        const node = ref.current
        if (!node) return

        const root = rootRef.current
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    onVisible()
                }
            },
            {
                root,
                threshold: 0.1,
            },
        )

        observer.observe(node)
        return () => observer.disconnect()
    }, [enabled, onVisible, rootRef])

    return <div ref={ref} className="h-2 w-full" />
}

function BuiltinToolsPane({
    provider,
    rightSearch,
    onRightSearchChange,
    selectedTools,
    onAddTool,
    onRemoveBuiltinTool,
}: {
    provider: BuiltinProviderGroup
    rightSearch: string
    onRightSearchChange: (value: string) => void
    selectedTools: ToolObj[]
    onAddTool: ToolSelectorPopoverProps["onAddTool"]
    onRemoveBuiltinTool?: ToolSelectorPopoverProps["onRemoveBuiltinTool"]
}) {
    const t = useT(toolSelectorCatalog)
    const filteredTools = useMemo(() => {
        const q = rightSearch.trim().toLowerCase()
        if (!q) return provider.tools
        return provider.tools.filter(
            (tool) =>
                tool.toolLabel.toLowerCase().includes(q) || tool.toolCode.toLowerCase().includes(q),
        )
    }, [provider.tools, rightSearch])

    const isSelected = useCallback(
        (tool: ProviderToolItem) => {
            return selectedTools.some((selected) =>
                tool.payloads.some((payload) => matchesToolPayload(selected, payload)),
            )
        },
        [selectedTools],
    )

    const handleToggle = useCallback(
        (tool: ProviderToolItem) => {
            const selected = isSelected(tool)
            const payload = (tool.payloads[0] ?? {}) as ToolObj

            if (selected && onRemoveBuiltinTool) {
                onRemoveBuiltinTool(payload)
                return
            }

            if (!selected) {
                onAddTool(payload, {
                    source: "builtin",
                    provider: tool.providerKey,
                    toolCode: tool.toolCode,
                })
            }
        },
        [isSelected, onAddTool, onRemoveBuiltinTool],
    )

    return (
        <div className="flex flex-col h-full">
            <div className="px-2 py-2 border-0 border-b border-solid border-border-muted">
                <InputAffix
                    variant="ghost"
                    prefix={<MagnifyingGlass size={14} className="text-muted-foreground" />}
                    placeholder={t("entityUi.toolSelector.searchProviderTools", {
                        provider: provider.providerLabel,
                    })}
                    aria-label={t("entityUi.toolSelector.searchProviderTools", {
                        provider: provider.providerLabel,
                    })}
                    value={rightSearch}
                    onValueChange={onRightSearchChange}
                    allowClear
                />
            </div>

            <GlideList className="flex-1 min-h-0 overflow-y-auto p-1">
                {filteredTools.map((tool) => {
                    const selected = isSelected(tool)
                    return (
                        <button
                            key={`${tool.providerKey}-${tool.toolCode}`}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => handleToggle(tool)}
                            className={clsx(
                                "ag-menu-row relative w-full border-none bg-transparent [font:inherit] cursor-pointer",
                                "flex items-center gap-2 px-2 py-1.5 rounded-sm text-left focus-ring-inset",
                            )}
                        >
                            <span className="min-w-0 flex-1 text-meta truncate">
                                {tool.toolLabel}
                            </span>
                            {selected && <Check size={12} className="text-foreground shrink-0" />}
                        </button>
                    )
                })}

                {filteredTools.length === 0 && (
                    <div className="py-6">
                        <EmptyState
                            image="simple"
                            description={
                                <span className="text-meta">
                                    {t("entityUi.toolSelector.noToolsFound")}
                                </span>
                            }
                        />
                    </div>
                )}
            </GlideList>
        </div>
    )
}

function GatewayActionsPaneHeaderWithHook({
    connection,
    useIntegrationInfo,
}: {
    connection: NonNullable<GatewayToolsBridge>["connections"][number]
    useIntegrationInfo: NonNullable<NonNullable<GatewayToolsBridge>["useIntegrationInfo"]>
}) {
    const info = useIntegrationInfo(connection.integration_key)
    const label = info.name || connection.integration_key.replace(/_/g, " ")
    return (
        <div className="px-2 pt-1 pb-0.5 text-meta text-muted-foreground truncate">
            {label} / {connection.slug}
        </div>
    )
}

function GatewayActionsPaneHeaderFallback({
    connection,
    renderIntegrationInfo,
}: {
    connection: NonNullable<GatewayToolsBridge>["connections"][number]
    renderIntegrationInfo?: NonNullable<GatewayToolsBridge>["renderIntegrationInfo"]
}) {
    const info = renderIntegrationInfo?.(connection.integration_key)
    const label = info?.name || connection.integration_key.replace(/_/g, " ")
    return (
        <div className="px-2 pt-1 pb-0.5 text-meta text-muted-foreground truncate">
            {label} / {connection.slug}
        </div>
    )
}

function GatewayActionsPane({
    gatewayTools,
    connection,
    rightSearch,
    onRightSearchChange,
    selectedToolNames,
    onAddTool,
    onRemoveTool,
    showMessage,
}: {
    gatewayTools: GatewayToolsBridge
    connection: NonNullable<GatewayToolsBridge>["connections"][number]
    rightSearch: string
    onRightSearchChange: (value: string) => void
    selectedToolNames: Set<string>
    onAddTool: ToolSelectorPopoverProps["onAddTool"]
    onRemoveTool?: ToolSelectorPopoverProps["onRemoveTool"]
    showMessage?: (content: string, type?: "success" | "error" | "info") => void
}) {
    const t = useT(toolSelectorCatalog)
    const {
        actions,
        total,
        isLoading,
        isFetchingNextPage,
        hasNextPage,
        requestMore,
        setSearch,
        prefetchThreshold,
    } = gatewayTools.useActions(connection.integration_key)

    const [pendingActionKey, setPendingActionKey] = useState<string | null>(null)
    const scrollRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        setSearch(rightSearch)
    }, [rightSearch, setSearch])

    useEffect(() => {
        return () => {
            setSearch("")
        }
    }, [setSearch])

    const sentinelIndex = useMemo(
        () => Math.max(0, actions.length - prefetchThreshold),
        [actions.length, prefetchThreshold],
    )

    const handleToggleAction = useCallback(
        async (action: {key: string; name: string}) => {
            const slug = gatewayTools.buildToolSlug(
                connection.provider_key,
                connection.integration_key,
                action.key,
                connection.slug,
            )

            if (selectedToolNames.has(slug)) {
                onRemoveTool?.(slug)
                return
            }

            try {
                setPendingActionKey(action.key)
                const detail = await gatewayTools.fetchActionDetail(
                    connection.provider_key,
                    connection.integration_key,
                    action.key,
                )
                const parameters = normalizeFunctionParametersSchema(detail.action?.schemas?.inputs)
                const newTool: ToolObj = {
                    type: "function",
                    function: {
                        name: slug,
                        description: detail.action?.description || action.name,
                        parameters,
                    },
                }
                onAddTool(newTool, {
                    source: "gateway",
                    provider: connection.provider_key,
                    toolCode: action.key,
                    toolLabel: action.key,
                    integrationKey: connection.integration_key,
                    connectionSlug: connection.slug,
                })
            } catch (error) {
                console.error("Failed to add gateway tool action", error)
                showMessage?.(tNow("entityUi.toolSelector.failedToLoadSchema"), "error")
            } finally {
                setPendingActionKey(null)
            }
        },
        [connection, gatewayTools, onAddTool, onRemoveTool, selectedToolNames, showMessage],
    )

    return (
        <div className="flex flex-col h-full">
            {gatewayTools.useIntegrationInfo ? (
                <GatewayActionsPaneHeaderWithHook
                    connection={connection}
                    useIntegrationInfo={gatewayTools.useIntegrationInfo}
                />
            ) : (
                <GatewayActionsPaneHeaderFallback
                    connection={connection}
                    renderIntegrationInfo={gatewayTools.renderIntegrationInfo}
                />
            )}

            <div className="px-2 py-1 border-0 border-b border-solid border-border-muted">
                <InputAffix
                    variant="ghost"
                    prefix={<MagnifyingGlass size={14} className="text-muted-foreground" />}
                    placeholder={t("entityUi.toolSelector.searchActions")}
                    aria-label={t("entityUi.toolSelector.searchActions")}
                    value={rightSearch}
                    onValueChange={onRightSearchChange}
                    allowClear
                />
                <div className="mt-1 text-meta text-muted-foreground">
                    {t("entityUi.toolSelector.actionCount", {count: total})}
                </div>
            </div>

            <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-1">
                {isLoading && actions.length === 0 ? (
                    <div className="flex items-center justify-center py-6">
                        <Spinner size="small" />
                    </div>
                ) : actions.length === 0 ? (
                    <div className="py-6">
                        <EmptyState
                            image="simple"
                            description={
                                <span className="text-meta">
                                    {t("entityUi.toolSelector.noActionsFound")}
                                </span>
                            }
                        />
                    </div>
                ) : (
                    <GlideList className="flex flex-col">
                        {actions.map((action, index) => {
                            const slug = gatewayTools.buildToolSlug(
                                connection.provider_key,
                                connection.integration_key,
                                action.key,
                                connection.slug,
                            )
                            const selected = selectedToolNames.has(slug)
                            const isPending = pendingActionKey === action.key

                            return (
                                <div key={action.key}>
                                    {index === sentinelIndex && (
                                        <VisibilitySentinel
                                            rootRef={scrollRef}
                                            enabled={hasNextPage && !isFetchingNextPage}
                                            onVisible={requestMore}
                                        />
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => void handleToggleAction(action)}
                                        disabled={isPending}
                                        aria-pressed={selected}
                                        className={clsx(
                                            "ag-menu-row relative w-full border-none bg-transparent [font:inherit]",
                                            "flex items-center gap-2 px-2 py-1.5 rounded-sm text-left cursor-pointer focus-ring-inset",
                                            isPending && "opacity-70 cursor-wait",
                                        )}
                                    >
                                        <span className="min-w-0 flex-1 flex flex-col leading-tight">
                                            <span className="text-meta truncate">
                                                {action.name}
                                            </span>
                                            <span className="text-meta text-muted-foreground truncate">
                                                {action.key}
                                            </span>
                                        </span>
                                        {isPending ? (
                                            <Spinner size="small" />
                                        ) : selected ? (
                                            <Check size={12} className="text-foreground shrink-0" />
                                        ) : null}
                                    </button>
                                </div>
                            )
                        })}

                        <VisibilitySentinel
                            rootRef={scrollRef}
                            enabled={hasNextPage && !isFetchingNextPage}
                            onVisible={requestMore}
                        />

                        {isFetchingNextPage && (
                            <div className="flex items-center justify-center py-2">
                                <Spinner size="small" />
                            </div>
                        )}
                    </GlideList>
                )}
            </div>
        </div>
    )
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

export const ToolSelectorPopover = memo(function ToolSelectorPopover({
    onAddTool,
    onRemoveTool,
    onRemoveBuiltinTool,
    selectedToolNames,
    selectedTools,
    disabled = false,
    renderProviderIcon,
    existingToolCount = 0,
    gatewayTools: gatewayToolsProp,
    trigger,
    onReferenceWorkflow,
    defaultOpen,
    container,
}: ToolSelectorPopoverProps) {
    const t = useT(toolSelectorCatalog)
    const {showMessage, gatewayTools: gatewayToolsFromContext, workflowReference} = useDrillInUI()

    const effectiveRenderProviderIcon = renderProviderIcon ?? defaultRenderProviderIcon
    const gatewayTools = gatewayToolsProp ?? gatewayToolsFromContext
    const effectiveSelectedToolNames = selectedToolNames ?? EMPTY_SET
    const effectiveSelectedTools = selectedTools ?? []

    const [open, setOpen] = useState(defaultOpen ?? false)
    const [leftSearch, setLeftSearch] = useState("")
    const [rightSearch, setRightSearch] = useState("")
    const [activePane, setActivePane] = useState<ActivePane>(null)

    useEffect(() => {
        setRightSearch("")
    }, [activePane])

    const builtinProviderGroups = useMemo(() => {
        const q = leftSearch.trim().toLowerCase()
        if (!q) return BUILTIN_PROVIDER_GROUPS
        return BUILTIN_PROVIDER_GROUPS.filter((group) => {
            if (group.providerLabel.toLowerCase().includes(q)) return true
            return group.tools.some(
                (tool) =>
                    tool.toolLabel.toLowerCase().includes(q) ||
                    tool.toolCode.toLowerCase().includes(q),
            )
        })
    }, [leftSearch])

    const gatewayConnections = useMemo(() => {
        if (!gatewayTools?.enabled) return []
        const q = leftSearch.trim().toLowerCase()
        if (!q) return gatewayTools.connections
        return gatewayTools.connections.filter((connection) =>
            [connection.integration_key, connection.slug, connection.name, connection.provider_key]
                .filter(Boolean)
                .some((value) => String(value).toLowerCase().includes(q)),
        )
    }, [gatewayTools, leftSearch])

    const activeBuiltinProvider = useMemo(() => {
        if (!activePane || activePane.kind !== "builtin") return null
        return (
            BUILTIN_PROVIDER_GROUPS.find((group) => group.providerKey === activePane.providerKey) ??
            null
        )
    }, [activePane])

    const activeGatewayConnection = useMemo(() => {
        if (!activePane || activePane.kind !== "connection") return null
        return gatewayTools?.connections.find((c) => c.id === activePane.connectionId) ?? null
    }, [activePane, gatewayTools?.connections])

    const resetAndClose = useCallback(() => {
        setOpen(false)
        setLeftSearch("")
        setRightSearch("")
        setActivePane(null)
    }, [])
    // Closed for real: else it would open by itself once it is on again.
    if (open && disabled) resetAndClose()

    const handleCreateInline = useCallback(() => {
        onAddTool(buildInlineFunctionTool(existingToolCount), {source: "custom"})
        resetAndClose()
    }, [existingToolCount, onAddTool, resetAndClose])

    const handleAddToolSelection = useCallback(
        (tool: ToolObj, meta?: ToolSelectionMeta) => {
            onAddTool(tool, meta)
            if (shouldCloseToolSelectorAfterAdd(meta)) resetAndClose()
        },
        [onAddTool, resetAndClose],
    )

    const handleOpenCatalog = useCallback(() => {
        resetAndClose()
        gatewayTools?.onOpenCatalog()
    }, [gatewayTools, resetAndClose])

    // The "Reference a workflow" section closes the popover and hands off to the host's
    // workflow-selector drawer (which lists/searches workflows and adds the reference).
    const handleOpenReferenceSelector = useCallback(() => {
        resetAndClose()
        onReferenceWorkflow?.()
    }, [resetAndClose, onReferenceWorkflow])

    const content = (
        <div className="flex h-90 w-[min(460px,calc(100vw-1.5rem))] bg-popover rounded-lg overflow-hidden border border-solid border-border-muted shadow-overlay sm:w-auto sm:min-w-[460px]">
            <div className="flex w-1/2 flex-col min-h-0 border-0 border-r border-solid border-border-muted sm:w-[232px]">
                <div className="shrink-0 px-2 py-2 border-0 border-b border-solid border-border-muted">
                    <InputAffix
                        variant="ghost"
                        value={leftSearch}
                        onValueChange={setLeftSearch}
                        prefix={<MagnifyingGlass size={14} className="text-muted-foreground" />}
                        placeholder={t("entityUi.toolSelector.searchIntegrations")}
                        aria-label={t("entityUi.toolSelector.searchIntegrations")}
                        allowClear
                    />
                </div>

                <GlideList className="flex-1 min-h-0 overflow-y-auto p-1 flex flex-col gap-1">
                    <div>
                        <SectionHeader
                            icon={<Wrench size={12} />}
                            title={t("entityUi.toolSelector.builtInTools")}
                        />
                        <div className="flex flex-col gap-0.5">
                            {builtinProviderGroups.map((group) => (
                                <HoverableRow
                                    key={group.providerKey}
                                    active={
                                        activePane?.kind === "builtin" &&
                                        activePane.providerKey === group.providerKey
                                    }
                                    onMouseEnter={() =>
                                        setActivePane({
                                            kind: "builtin",
                                            providerKey: group.providerKey,
                                        })
                                    }
                                    left={
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="flex h-4 w-4 items-center justify-center text-muted-foreground shrink-0">
                                                {effectiveRenderProviderIcon(group.providerKey)}
                                            </span>
                                            <span className="text-meta truncate">
                                                {group.providerLabel}
                                            </span>
                                        </div>
                                    }
                                    right={
                                        <CaretRight
                                            size={12}
                                            className="text-muted-foreground shrink-0"
                                        />
                                    }
                                />
                            ))}

                            {builtinProviderGroups.length === 0 && (
                                <div className="px-2 py-2 text-meta text-muted-foreground">
                                    {t("entityUi.toolSelector.noBuiltInMatches")}
                                </div>
                            )}
                        </div>
                    </div>

                    {gatewayTools?.enabled && (
                        <div>
                            <SectionHeader
                                icon={<Plugs size={12} />}
                                title={t("entityUi.toolSelector.thirdPartyTools")}
                                right={
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("entityUi.toolSelector.browseThirdParty")}
                                        onClick={handleOpenCatalog}
                                        className="h-5"
                                    >
                                        <Plus size={12} />
                                    </Button>
                                }
                            />
                            <div className="flex flex-col gap-0.5">
                                {gatewayTools.connectionsLoading &&
                                gatewayConnections.length === 0 ? (
                                    <div className="flex items-center justify-center py-3">
                                        <Spinner size="small" />
                                    </div>
                                ) : gatewayConnections.length === 0 ? (
                                    <div className="px-2 py-2 text-meta text-muted-foreground">
                                        {t("entityUi.toolSelector.noConnectedTools")}
                                    </div>
                                ) : (
                                    gatewayConnections.map((connection) => {
                                        const isActive =
                                            activePane?.kind === "connection" &&
                                            activePane.connectionId === connection.id

                                        if (gatewayTools.useIntegrationInfo) {
                                            return (
                                                <GatewayConnectionRowWithHook
                                                    key={connection.id}
                                                    connection={connection}
                                                    active={isActive}
                                                    onHover={() =>
                                                        setActivePane({
                                                            kind: "connection",
                                                            connectionId: connection.id,
                                                        })
                                                    }
                                                    useIntegrationInfo={
                                                        gatewayTools.useIntegrationInfo
                                                    }
                                                />
                                            )
                                        }

                                        return (
                                            <GatewayConnectionRowFallback
                                                key={connection.id}
                                                connection={connection}
                                                active={isActive}
                                                onHover={() =>
                                                    setActivePane({
                                                        kind: "connection",
                                                        connectionId: connection.id,
                                                    })
                                                }
                                                renderIntegrationInfo={
                                                    gatewayTools.renderIntegrationInfo
                                                }
                                            />
                                        )
                                    })
                                )}
                            </div>
                        </div>
                    )}

                    <div>
                        <SectionHeader
                            icon={<Code size={12} />}
                            title={t("entityUi.toolSelector.customTools")}
                            right={
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("entityUi.toolSelector.createInlineTool")}
                                    onClick={handleCreateInline}
                                    className="h-5"
                                >
                                    <Plus size={12} />
                                </Button>
                            }
                        />
                        <div className="px-2 pb-1 text-meta text-muted-foreground">
                            {t("entityUi.toolSelector.createInlineTool")}
                        </div>
                    </div>

                    {workflowReference?.enabled && onReferenceWorkflow && (
                        <div>
                            <SectionHeader
                                icon={<GraphIcon size={12} />}
                                title={t("entityUi.toolSelector.referenceWorkflow")}
                                right={
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("entityUi.toolSelector.referenceWorkflow")}
                                        onClick={handleOpenReferenceSelector}
                                        className="h-5"
                                    >
                                        <Plus size={12} />
                                    </Button>
                                }
                            />
                            <div className="px-2 pb-1 text-meta text-muted-foreground">
                                {t("entityUi.toolSelector.runWorkflowAsTool")}
                            </div>
                        </div>
                    )}
                </GlideList>
            </div>

            <div className="w-1/2 h-full bg-popover sm:w-[232px]">
                {activeBuiltinProvider ? (
                    <BuiltinToolsPane
                        provider={activeBuiltinProvider}
                        rightSearch={rightSearch}
                        onRightSearchChange={setRightSearch}
                        selectedTools={effectiveSelectedTools}
                        onAddTool={handleAddToolSelection}
                        onRemoveBuiltinTool={onRemoveBuiltinTool}
                    />
                ) : gatewayTools?.enabled && activeGatewayConnection ? (
                    <GatewayActionsPane
                        gatewayTools={gatewayTools}
                        connection={activeGatewayConnection}
                        rightSearch={rightSearch}
                        onRightSearchChange={setRightSearch}
                        selectedToolNames={effectiveSelectedToolNames}
                        onAddTool={handleAddToolSelection}
                        onRemoveTool={onRemoveTool}
                        showMessage={showMessage}
                    />
                ) : (
                    <div className="h-full flex items-center justify-center px-4 text-center">
                        <span className="text-meta text-muted-foreground">
                            {t("entityUi.toolSelector.hoverToBrowse")}
                        </span>
                    </div>
                )}
            </div>
        </div>
    )

    return (
        <Popover
            open={open}
            onOpenChange={(nextOpen) => {
                if (disabled) return
                if (!nextOpen) {
                    resetAndClose()
                    return
                }
                setOpen(true)
            }}
        >
            {/* `disabled` is not forwarded here: `trigger` can be any node, and Radix would
                merge the attribute onto a non-form element. Opening is gated in `onOpenChange`. */}
            <PopoverTrigger asChild>
                {trigger ?? (
                    <Button variant="outline" size="sm" disabled={disabled}>
                        <Plus size={14} />
                        {t("entityUi.toolSelector.tool")}
                    </Button>
                )}
            </PopoverTrigger>
            {/* antd's `.ant-dropdown` root carries no chrome (the panel below owns its border,
                radius and shadow), so the Radix content is stripped back to a bare positioner. */}
            <PopoverContent
                container={container}
                side="bottom"
                align="start"
                aria-label={t("entityUi.toolSelector.addTool")}
                className="w-auto rounded-none border-0 bg-transparent p-0 shadow-none"
            >
                {content}
            </PopoverContent>
        </Popover>
    )
})
