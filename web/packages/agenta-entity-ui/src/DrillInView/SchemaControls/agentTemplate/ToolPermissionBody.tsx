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
    SearchInput,
} from "@agenta/ui/composed"
import {useIsPanePhone, usePaneAnnounce} from "@agenta/ui/pane"
import {Field, SkeletonBlock} from "@agenta/ui/ui"
import {MagnifyingGlassIcon, WrenchIcon} from "@phosphor-icons/react"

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
    /** Per-tool rules, shown next to "Custom". */
    overrideCount: number
    onPick: (preset: PermissionPresetValue) => void
    /** Which preset this is needs the tool list: a skeleton shows. */
    pending?: boolean
    /** One line under the select, for a value that the rules below made. */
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
    /** Off for a source where "deny" means that the tool is off, not refused. */
    denyIsRed?: boolean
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
    denyIsRed = true,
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
            <Field
                label={t("entityUi.permissionDrawer.defaultPermission")}
                tooltip={t("entityUi.permissionDrawer.defaultPermissionNote")}
            >
                {presets.pending ? (
                    <SkeletonBlock
                        shape="soft"
                        className="h-control in-data-[part-size=phone]:h-11"
                    />
                ) : (
                    <DefaultPermissionSelect presets={presets} disabled={off} />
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
                    denyIsRed={denyIsRed}
                    disabled={off || toolsDisabled}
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
}: {
    /** From the `Field` around it. */
    id?: string
    presets: PermissionPresetSource
    disabled: boolean
}) {
    const t = useT(permissionDrawerCatalog)
    const {options, value, overrideCount, onPick, note} = presets
    const noteId = useId()
    const announce = usePaneAnnounce()
    // The rule that changes it is further down, so a screen reader hears the line when it appears.
    const saidNote = useRef(note)
    useEffect(() => {
        if (note && note !== saidNote.current) announce(note)
        saidNote.current = note
    }, [announce, note])
    const select = (
        <PermissionPolicySelect
            id={id}
            aria-describedby={note ? noteId : undefined}
            value={value}
            onChange={(next) => {
                const picked = options.find((option) => option.value === next)
                if (picked) onPick(picked.value)
            }}
            options={options.map(({label, ...option}) => ({
                ...option,
                title:
                    option.value === "custom" && option.value === value && overrideCount > 0
                        ? t("entityUi.permissionDrawer.presetWithOverrides", {
                              label,
                              count: overrideCount,
                          })
                        : label,
            }))}
            disabled={disabled}
        />
    )
    return (
        <div className="flex min-w-0 flex-col gap-1">
            {select}
            {note ? (
                <span id={noteId} className="text-meta text-muted-foreground">
                    {note}
                </span>
            ) : null}
        </div>
    )
}

function ToolGroups({
    catalog,
    ...row
}: {
    catalog: Extract<ToolCatalog, {kind: "loading" | "ready"}>
} & Required<
    Pick<ToolPermissionBodyProps, "valueOf" | "onChangeTool" | "optionsOf" | "staleLabel">
> & {denyIsRed: boolean; disabled: boolean}) {
    const t = useT(permissionDrawerCatalog)
    const phone = useIsPanePhone()
    const [query, setQuery] = useState("")
    const tools = catalog.kind === "ready" ? catalog.tools : null
    const groups = useMemo(() => {
        const {readOnly, write} = partitionToolsByAccess(tools ?? [])
        return [
            {
                key: "read",
                label: "entityUi.permissionDrawer.readOnlyGroup" as const,
                tools: readOnly,
            },
            {key: "write", label: "entityUi.permissionDrawer.writeGroup" as const, tools: write},
        ].filter((group) => group.tools.length > 0)
    }, [tools])

    const count = catalog.kind === "ready" ? catalog.tools.length : catalog.count
    const search = {
        value: query,
        onChange: setQuery,
        placeholder: count
            ? t("entityUi.permissionDrawer.searchToolCount", {count})
            : t("entityUi.permissionDrawer.searchTools"),
    }
    // A phone has no room for it next to the label.
    const searchRow = phone ? (
        <SearchInput
            value={query}
            onValueChange={setQuery}
            placeholder={search.placeholder}
            aria-label={search.placeholder}
        />
    ) : null

    if (!tools)
        return (
            <div
                role="status"
                aria-busy
                aria-label={t("entityUi.permissionDrawer.loadingTools")}
                className="flex min-w-0 flex-col gap-4"
            >
                {searchRow}
                <ListGroupSkeleton rows={3} label lines={2} mark={false} end />
                <ListGroupSkeleton rows={2} label lines={2} mark={false} end />
            </div>
        )

    const needle = query.trim().toLowerCase()
    const none = needle !== "" && !tools.some((tool) => matches(tool, needle))
    return (
        <>
            {searchRow}
            {(none ? groups.slice(0, 1) : groups).map((group, index) => {
                const label = t(group.label)
                const shown = needle
                    ? group.tools.filter((tool) => matches(tool, needle))
                    : group.tools
                return (
                    // The label stays mounted with its search field, whatever the search finds.
                    <div key={index} className="flex min-w-0 flex-col gap-1">
                        <GroupLabel search={index === 0 && !phone ? search : undefined}>
                            {label}
                        </GroupLabel>
                        {none ? (
                            <EmptyBlock
                                icon={<MagnifyingGlassIcon />}
                                title={t("entityUi.permissionDrawer.noToolsMatch", {
                                    query: query.trim(),
                                })}
                                description={t("entityUi.permissionDrawer.tryAnotherName")}
                                action={{
                                    label: t("entityUi.permissionDrawer.clearSearch"),
                                    onSelect: () => setQuery(""),
                                }}
                            />
                        ) : (
                            <ListGroup aria-label={label} lines={2}>
                                {shown.length ? (
                                    shown.map((tool) => (
                                        <ToolPermissionRow
                                            key={tool.key}
                                            tool={tool}
                                            permission={row.valueOf(tool)}
                                            options={row.optionsOf(tool.key)}
                                            staleLabel={row.staleLabel}
                                            denyIsRed={row.denyIsRed}
                                            disabled={row.disabled}
                                            onChange={row.onChangeTool}
                                        />
                                    ))
                                ) : (
                                    <EmptyRow icon={<MagnifyingGlassIcon />}>
                                        {t("entityUi.permissionDrawer.noMatchesInGroup")}
                                    </EmptyRow>
                                )}
                            </ListGroup>
                        )}
                    </div>
                )
            })}
        </>
    )
}

interface ToolPermissionRowProps {
    tool: CatalogToolInfo
    permission: GatewayPermission
    options: readonly PermissionPolicyOption[]
    staleLabel: string
    denyIsRed: boolean
    disabled: boolean
    onChange: (toolKey: string, permission: GatewayPermission) => void
}

// Memoized: a server can list hundreds of tools, and each keystroke of the search renders the list.
const ToolPermissionRow = memo(function ToolPermissionRow({
    tool,
    permission,
    options,
    staleLabel,
    denyIsRed,
    disabled,
    onChange,
}: ToolPermissionRowProps) {
    const t = useT(permissionDrawerCatalog)
    const name = tool.name || humanizeActionKey(tool.key)
    return (
        <ListRow
            title={name}
            meta={tool.description || t("entityUi.permissionDrawer.noDescription")}
            tooltip={tool.description}
            end={{
                kind: "control",
                badge: tool.stale
                    ? {kind: "status", tone: "default", label: staleLabel}
                    : undefined,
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
                        tone={denyIsRed && permission === "deny" ? "destructive" : "default"}
                        aria-label={t("entityUi.permissionDrawer.permissionFor", {tool: name})}
                    />
                ),
            }}
        />
    )
})

/** The shape of the body while its view loads. */
export function ToolPermissionSkeleton() {
    return (
        <>
            <FieldSkeleton />
            <ListGroupSkeleton rows={3} label lines={2} mark={false} end />
            <ListGroupSkeleton rows={2} label lines={2} mark={false} end />
        </>
    )
}
