/** The permissions of one source: its default, and one row per tool. */
import {memo, useEffect, useId, useMemo, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import permissionDrawerCatalog from "@agenta/i18n/catalogs/entityUi.permissionDrawer"
import {humanizeActionKey} from "@agenta/shared/utils"
import {
    Banner,
    EmptyBlock,
    EmptyRow,
    FieldSkeleton,
    GroupLabel,
    ListGroup,
    ListGroupSkeleton,
    ListRow,
    RowBadgeView,
    SearchInput,
} from "@agenta/ui/composed"
import {MagnifyingGlassIcon, WrenchIcon} from "@agenta/ui/icons"
import {useIsPanePhone, usePaneAnnounce} from "@agenta/ui/pane"
import {Field, SkeletonBlock} from "@agenta/ui/ui"

import {
    partitionToolsByAccess,
    TOOL_PERMISSION_OPTIONS,
    type CatalogToolInfo,
    type PermissionPresetValue,
} from "../integrationPolicy"
import type {GatewayPermission} from "../toolUtils"

import {PermissionPolicySelect, type PermissionPolicyOption} from "./PermissionPolicySelect"

/** The tools of one source, as far as they are known. */
export type ToolCatalog =
    /** `count`: the last known number of tools. */
    | {kind: "loading"; count?: number}
    | {kind: "failed"; message: string; onRetry?: () => void; retrying?: boolean}
    /** Nobody can read the list yet; the view says why. */
    | {kind: "unread"}
    | {kind: "ready"; tools: CatalogToolInfo[]; empty: {title: string; description?: string}}

export interface PermissionPresetOption {
    value: PermissionPresetValue
    label: string
    help: string
    disabled?: boolean
    separatorBefore?: boolean
}

/** The default permission: the presets, and the one the saved policy reads back as. */
export interface PermissionPresetSource {
    options: PermissionPresetOption[]
    value: PermissionPresetValue
    /** Per-tool rules, shown next to "Custom" as the value. */
    overrideCount: number
    onPick: (preset: PermissionPresetValue) => void
    /** Which preset this is needs the tool list: a skeleton shows. */
    pending?: boolean
    /** Replaces the help under the select, for a value that the rules below made. */
    note?: string
}

export interface ToolPermissionBodyProps {
    catalog: ToolCatalog
    presets: PermissionPresetSource
    /** The value a row shows. */
    valueOf: (tool: CatalogToolInfo) => GatewayPermission
    onChangeTool: (toolKey: string, permission: GatewayPermission) => void
    /** The values of one tool. */
    optionsOf?: (toolKey: string) => readonly PermissionPolicyOption[]
    /** The badge of a saved rule whose tool the source does not list. */
    staleLabel?: string
    /**
     * Agenta's own tools (Agenta tools, Build kit). "deny" means off there, so it is not red; a row
     * is one line where a pointer can hover for the description.
     */
    ownTools?: boolean
    /** False for a short list. */
    searchable?: boolean
    /** The controls are off; the search works. */
    disabled?: boolean
    /** Only the tools are off; the default permission can still change (it is on "Off"). */
    toolsDisabled?: boolean
    /** A banner above asks for a fix first: everything here is dimmed and inert. */
    blocked?: boolean
    /** Under the groups. */
    children?: ReactNode
}

/** Name, key and description, so a person can search for what a tool does. */
const matches = (tool: CatalogToolInfo, search: string) =>
    `${tool.key} ${tool.name ?? ""} ${tool.description ?? ""}`.toLowerCase().includes(search)

const allOptions = () => TOOL_PERMISSION_OPTIONS

/** Draws a list of groups, not a container: a `PaneBody` around it scrolls and spaces them. */
export function ToolPermissionBody({
    catalog,
    presets,
    valueOf,
    onChangeTool,
    optionsOf = allOptions,
    staleLabel,
    ownTools = false,
    searchable = true,
    disabled = false,
    toolsDisabled = false,
    blocked = false,
    children,
}: ToolPermissionBodyProps) {
    const t = useT(permissionDrawerCatalog)
    const off = disabled || blocked
    return (
        <div
            inert={blocked}
            className={`flex min-w-0 flex-col gap-4 ${blocked ? "opacity-50" : ""}`}
        >
            <Field label={t("entityUi.permissionDrawer.defaultPermission")}>
                {presets.pending ? (
                    <div className="flex flex-col gap-1.5">
                        <SkeletonBlock
                            shape="soft"
                            className="h-control in-data-[part-size=phone]:h-[var(--phone-field)]"
                        />
                        {ownTools ? null : (
                            <span className="flex h-4 items-center">
                                <SkeletonBlock className="h-2.5 w-40" />
                            </span>
                        )}
                    </div>
                ) : (
                    <DefaultPermissionSelect presets={presets} disabled={off} ownTools={ownTools} />
                )}
            </Field>
            {catalog.kind === "unread" ? null : catalog.kind === "failed" ? (
                <Banner
                    tone="warning"
                    actions={
                        catalog.onRetry && [
                            {
                                label: t("entityUi.permissionDrawer.retry"),
                                onSelect: catalog.onRetry,
                                busy: catalog.retrying,
                            },
                        ]
                    }
                >
                    {catalog.message}
                </Banner>
            ) : catalog.kind === "ready" && catalog.tools.length === 0 ? (
                <EmptyBlock icon={<WrenchIcon />} {...catalog.empty} />
            ) : (
                <ToolGroups
                    catalog={catalog}
                    valueOf={valueOf}
                    onChangeTool={onChangeTool}
                    optionsOf={optionsOf}
                    staleLabel={staleLabel ?? t("entityUi.permissionDrawer.notInCatalog")}
                    ownTools={ownTools}
                    searchable={searchable}
                    disabled={off || toolsDisabled}
                    searchDisabled={ownTools && disabled}
                />
            )}
            {children}
        </div>
    )
}

function DefaultPermissionSelect({
    id,
    presets,
    disabled,
    ownTools,
}: {
    /** From the `Field` around it. */
    id?: string
    presets: PermissionPresetSource
    disabled: boolean
    ownTools: boolean
}) {
    const t = useT(permissionDrawerCatalog)
    const {options, value, overrideCount, onPick, note} = presets
    const lineId = useId()
    const picked = options.find((option) => option.value === value)
    // "Custom" says its count in the select, and Agenta's own tools explain a choice in the menu.
    const line = note ?? (ownTools || value === "custom" ? undefined : picked?.help)
    const announce = usePaneAnnounce()
    // The rule that changes it is further down, so a screen reader hears the line when it appears.
    const saidNote = useRef(note)
    useEffect(() => {
        if (note && note !== saidNote.current) announce(note)
        saidNote.current = note
    }, [announce, note])
    const custom = options.find((option) => option.value === "custom")
    const changed = custom && value === "custom" && overrideCount > 0
    const count = {label: custom?.label ?? "", count: overrideCount}
    const select = (
        <PermissionPolicySelect
            id={id}
            aria-describedby={line ? lineId : undefined}
            value={value}
            onChange={(next) => {
                const option = options.find((each) => each.value === next)
                if (option) onPick(option.value)
            }}
            valueText={
                changed
                    ? ownTools
                        ? t("entityUi.permissionDrawer.presetWithChanges", count)
                        : t("entityUi.permissionDrawer.presetWithOverrides", count)
                    : undefined
            }
            options={options.map(({label, ...option}) => ({...option, title: label}))}
            disabled={disabled}
        />
    )
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            {select}
            {line ? (
                <span id={lineId} className="text-meta font-normal text-muted-foreground">
                    {line}
                </span>
            ) : null}
        </div>
    )
}

function ToolGroups({
    catalog,
    searchable = true,
    searchDisabled,
    ...row
}: {
    catalog: Extract<ToolCatalog, {kind: "loading" | "ready"}>
} & Required<
    Pick<ToolPermissionBodyProps, "valueOf" | "onChangeTool" | "optionsOf" | "staleLabel">
> & {
        ownTools: boolean
        disabled: boolean
        searchable?: boolean
        searchDisabled?: boolean
    }) {
    const t = useT(permissionDrawerCatalog)
    const phone = useIsPanePhone()
    const lines = useToolRowLines(row.ownTools)
    const [query, setQuery] = useState("")
    const tools = catalog.kind === "ready" ? catalog.tools : null
    const groups = useMemo(() => {
        const {readOnly, write} = partitionToolsByAccess(tools ?? [])
        const all = [
            {
                key: "read",
                label: "entityUi.permissionDrawer.readOnlyGroup" as const,
                tools: readOnly,
            },
            {key: "write", label: "entityUi.permissionDrawer.writeGroup" as const, tools: write},
        ]
        return tools ? all.filter((group) => group.tools.length > 0) : all
    }, [tools])

    const count = catalog.kind === "ready" ? catalog.tools.length : catalog.count
    const search = {
        value: query,
        onChange: setQuery,
        placeholder: count
            ? t("entityUi.permissionDrawer.searchToolCount", {count})
            : t("entityUi.permissionDrawer.searchTools"),
        disabled: searchDisabled,
    }
    // A phone has no room for it next to the label.
    const searchRow =
        searchable && phone ? (
            <SearchInput
                value={query}
                onValueChange={setQuery}
                placeholder={search.placeholder}
                aria-label={search.placeholder}
                disabled={searchDisabled}
            />
        ) : null

    const needle = query.trim().toLowerCase()
    const none = tools !== null && needle !== "" && !tools.some((tool) => matches(tool, needle))
    return (
        <div
            role={tools ? undefined : "status"}
            aria-busy={!tools || undefined}
            aria-label={tools ? undefined : t("entityUi.permissionDrawer.loadingTools")}
            className="flex min-w-0 flex-col gap-4"
        >
            {searchRow}
            {(none ? groups.slice(0, 1) : groups).map((group, index) => {
                const label = t(group.label)
                const shown = needle
                    ? group.tools.filter((tool) => matches(tool, needle))
                    : group.tools
                return (
                    // The label stays mounted with its search field, while the tools load too.
                    <div key={index} className="flex min-w-0 flex-col gap-1">
                        <GroupLabel
                            text={tools ? undefined : "loading"}
                            search={searchable && index === 0 && !phone ? search : undefined}
                        >
                            {label}
                        </GroupLabel>
                        {!tools ? (
                            <ListGroupSkeleton
                                rows={index === 0 ? 3 : 2}
                                lines={lines}
                                mark={false}
                                end
                            />
                        ) : none ? (
                            <EmptyBlock
                                icon={<MagnifyingGlassIcon />}
                                title={t("entityUi.permissionDrawer.noToolsMatch", {
                                    query: query.trim(),
                                })}
                                description={t("entityUi.permissionDrawer.tryAnotherName")}
                                action={{clearSearch: () => setQuery("")}}
                            />
                        ) : (
                            <ListGroup aria-label={label} lines={lines}>
                                {shown.length ? (
                                    shown.map((tool) => (
                                        <ToolPermissionRow
                                            key={tool.key}
                                            tool={tool}
                                            permission={row.valueOf(tool)}
                                            options={row.optionsOf(tool.key)}
                                            staleLabel={row.staleLabel}
                                            ownTools={row.ownTools}
                                            disabled={row.disabled}
                                            onChange={row.onChangeTool}
                                        />
                                    ))
                                ) : (
                                    <EmptyRow>
                                        {t("entityUi.permissionDrawer.noMatchesInGroup")}
                                    </EmptyRow>
                                )}
                            </ListGroup>
                        )}
                    </div>
                )
            })}
        </div>
    )
}

interface ToolPermissionRowProps {
    tool: CatalogToolInfo
    permission: GatewayPermission
    options: readonly PermissionPolicyOption[]
    staleLabel: string
    ownTools: boolean
    disabled: boolean
    onChange: (toolKey: string, permission: GatewayPermission) => void
}

// Memoized: a server can list hundreds of tools, and each keystroke of the search renders the list.
const ToolPermissionRow = memo(function ToolPermissionRow({
    tool,
    permission,
    options,
    staleLabel,
    ownTools,
    disabled,
    onChange,
}: ToolPermissionRowProps) {
    const t = useT(permissionDrawerCatalog)
    const name = tool.name || humanizeActionKey(tool.key)
    return (
        <ListRow
            title={name}
            meta={tool.description || t("entityUi.permissionDrawer.noDescription")}
            titleChip={
                tool.stale ? (
                    <RowBadgeView badge={{kind: "status", tone: "default", label: staleLabel}} />
                ) : undefined
            }
            tooltip={tool.description}
            end={{
                kind: "control",
                node: (
                    <PermissionPolicySelect
                        variant="row"
                        value={permission}
                        onChange={(value) => {
                            const picked = TOOL_PERMISSION_OPTIONS.find(
                                (option) => option.value === value,
                            )
                            if (picked) onChange(tool.key, picked.value)
                        }}
                        options={options}
                        disabled={disabled}
                        tone={!ownTools && permission === "deny" ? "destructive" : "default"}
                        aria-label={t("entityUi.permissionDrawer.permissionFor", {tool: name})}
                    />
                ),
            }}
        />
    )
})

/** A phone cannot hover, so there every tool row shows its description. */
const useToolRowLines = (ownTools: boolean) => {
    const phone = useIsPanePhone()
    return ownTools && !phone ? 1 : 2
}

/** The shape of Agenta's own tools while their view loads. */
export function OwnToolsSkeleton() {
    const lines = useToolRowLines(true)
    return (
        <>
            <FieldSkeleton />
            <ListGroupSkeleton label rows={3} lines={lines} mark={false} end />
            <ListGroupSkeleton label rows={2} lines={lines} mark={false} end />
        </>
    )
}

/** The shape of the body while its view loads. */
export function ToolPermissionSkeleton() {
    return (
        <>
            <FieldSkeleton />
            <div inert>
                <ToolGroups
                    catalog={{kind: "loading"}}
                    valueOf={() => "inherit"}
                    onChangeTool={() => undefined}
                    optionsOf={allOptions}
                    staleLabel=""
                    ownTools={false}
                    disabled
                />
            </div>
        </>
    )
}
