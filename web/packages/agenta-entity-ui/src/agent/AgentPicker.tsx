import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
    type Workflow,
} from "@agenta/entities/workflow"
import {createT, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentPickerCatalog from "@agenta/i18n/catalogs/entityUi.agentPicker"
import {IconTile, type IconTileSize} from "@agenta/ui/composed"
import {
    cn,
    MENU_ITEM,
    Popover,
    PopoverContent,
    PopoverTrigger,
    SkeletonBlock,
    Spinner,
} from "@agenta/ui/ui"
import {
    ArrowClockwise,
    CaretDown,
    Check,
    MagnifyingGlass,
    Plus,
    Robot,
    X,
} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useAgentIconChrome} from "./agentIcon"

/** The shape of the control that opens the panel. */
export type AgentPickerTriggerVariant = "field" | "pill"

export interface AgentPickerProps {
    /** The bound agent, by workflow id. */
    value?: string | null
    onChange: (agentId: string) => void
    /** Absent ⇒ the control reads as a bound fact rather than offering a dead tap target. */
    disabled?: boolean
    /**
     * `field` fills its container like a form control; `pill` hugs its label, for a toolbar or a
     * composer. The panel is identical either way.
     */
    trigger?: AgentPickerTriggerVariant
    /** Shown when a "New agent" row should close the list. Absent ⇒ no row. */
    onCreateAgent?: () => void
    createLabel?: string
    placeholder?: string
    searchPlaceholder?: string
    /**
     * The bound agent's name when the agents list cannot resolve it — the playground binds by
     * REVISION id, which is not in the list, so the host passes the label it already has.
     */
    fallbackName?: string | null
    triggerAriaLabel?: string
    /** The binding is missing or wrong: the control wears the app's error border. */
    invalid?: boolean
    triggerClassName?: string
    contentClassName?: string
    side?: "top" | "right" | "bottom" | "left"
    align?: "start" | "center" | "end"
}

// `agentLabel` also feeds the search filter, outside render.
const tNow = createT(agentPickerCatalog)

const agentLabel = (agent: Workflow): string =>
    agent.name?.trim() || agent.slug?.trim() || tNow("entityUi.agentPicker.untitledAgent")

const agentDescription = (agent: Workflow): string => agent.description?.trim() ?? ""

/** The panel with nothing to list: what it is, and one quiet line at most. */
const AgentPickerNote = ({
    role,
    title,
    body,
}: {
    role: "status" | "alert"
    title: string
    body?: string
}) => (
    <div role={role} className="flex flex-col gap-1 px-3 py-5 text-center text-label">
        <span className="min-w-0 break-words font-medium text-foreground">{title}</span>
        {body ? <span className="text-muted-foreground">{body}</span> : null}
    </div>
)

/** An action under the list, on the rows' own line. */
const AgentPickerAction = ({
    icon,
    label,
    busy = false,
    onSelect,
}: {
    icon: React.ReactNode
    label: string
    busy?: boolean
    onSelect: () => void
}) => (
    <button
        type="button"
        onClick={busy ? undefined : onSelect}
        aria-busy={busy || undefined}
        className={cn(
            MENU_ITEM,
            "focus-ring-inset appearance-none border-0 bg-transparent text-left font-[inherit] text-foreground hover:bg-accent aria-busy:cursor-default aria-busy:hover:bg-transparent",
        )}
    >
        {/* The Mark's slot, so the label lines up with the names. */}
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
            {busy ? <Spinner size="small" /> : icon}
        </span>
        <span className="min-w-0 truncate">{label}</span>
    </button>
)

/** A legacy `box` size class, read as an IconTile size. */
const BOX_SIZE: Record<string, IconTileSize> = {
    "size-4": 16,
    "size-5": 20,
    "size-6": 24,
    "size-8": 32,
    "size-10": 40,
}

/** The glyph size each Mark size takes (theme `mark-*` usage). */
const GLYPH_SIZE: Record<IconTileSize, number> = {16: 10, 20: 12, 24: 14, 32: 16, 40: 20}

/**
 * The agent's Mark: an `IconTile` in the agent's own colour, neutral when it has no icon.
 * Exported so every list that names agents draws the same Mark.
 */
export const AgentChip = ({
    workflowId,
    size,
    box,
    className,
}: {
    workflowId: string | null
    /** The Mark size, by place: 16 nav and menus, 20 pickers, 24 rows, 32 headers. */
    size?: IconTileSize
    /** @deprecated Pass `size`. A `size-*` class here maps to it; other classes are layout. */
    box?: string
    /** @deprecated The glyph size comes from `size`. */
    glyph?: number
    className?: string
}) => {
    const legacy = box?.split(/\s+/).filter(Boolean) ?? []
    const tile = size ?? legacy.map((name) => BOX_SIZE[name]).find(Boolean) ?? 24
    const layout = legacy.filter((name) => !BOX_SIZE[name] && !name.startsWith("!rounded"))
    const glyph = GLYPH_SIZE[tile]
    const chrome = useAgentIconChrome(workflowId, {
        size: glyph,
        fallbackGlyph: <Robot aria-hidden size={glyph} />,
    })
    return (
        <IconTile
            size={tile}
            className={cn(chrome.customised && chrome.className, layout, className)}
            style={chrome.style}
        >
            {chrome.glyph}
        </IconTile>
    )
}

const AgentPickerRow = ({
    agent,
    selected,
    trailing,
    rowRef,
    onKeyDown,
    onSelect,
}: {
    agent: Workflow
    selected: boolean
    /** Drawn where the check goes — a spinner while the pick is landing. */
    trailing?: React.ReactNode
    rowRef: (node: HTMLButtonElement | null) => void
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void
    onSelect: () => void
}) => (
    <button
        ref={rowRef}
        type="button"
        role="option"
        aria-selected={selected}
        onKeyDown={onKeyDown}
        onClick={onSelect}
        className={[
            MENU_ITEM,
            "focus-ring-inset appearance-none border-0 text-left font-[inherit] text-foreground",
            "transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out)]",
            // The bound agent keeps a tint of its own, so "which one is this set to" survives
            // the pointer moving down the list — a selected row that only differs by a check
            // mark loses its answer the moment something else is hovered.
            selected ? "bg-selected" : "bg-transparent hover:bg-accent",
        ].join(" ")}
    >
        <AgentChip workflowId={String(agent.id)} size={20} />
        {/* One weight down the column: the tint and the check say which one is bound. */}
        <span className="min-w-0 flex-1 truncate" title={agentDescription(agent) || undefined}>
            {agentLabel(agent)}
        </span>
        {trailing ??
            (selected ? (
                <Check aria-hidden size={16} className="shrink-0 text-foreground" />
            ) : null)}
    </button>
)

export interface AgentPickerPanelProps {
    /** The agents already chosen — each wears the tint and the check. */
    selectedIds: readonly string[]
    /** The row whose pick is still landing — it shows a spinner where its check will go. */
    pendingId?: string | null
    onSelect: (agentId: string) => void
    searchPlaceholder?: string
    onCreateAgent?: () => void
    createLabel?: string
    /** A create is in flight: the footer row spins and says `creatingLabel`. */
    creating?: boolean
    creatingLabel?: string
    /** Take the caret on mount. On by default: the panel opens to be typed into. */
    autoFocusSearch?: boolean
}

/**
 * The picker's panel on its own — the search, the rows, the "New agent" footer — for a host
 * that already has a popover to put it in (a menu row's flyout, say). `AgentPicker` is this
 * panel behind its own trigger.
 */
export const AgentPickerPanel = ({
    selectedIds,
    pendingId = null,
    onSelect,
    searchPlaceholder: searchPlaceholderProp,
    onCreateAgent,
    createLabel: createLabelProp,
    creating = false,
    creatingLabel,
    autoFocusSearch = true,
}: AgentPickerPanelProps) => {
    const t = useT(agentPickerCatalog, commonCatalog)
    const searchPlaceholder = searchPlaceholderProp ?? t("entityUi.agentPicker.searchAgents")
    const createLabel = createLabelProp ?? t("entityUi.agentPicker.newAgent")
    const [query, setQuery] = useState("")
    const searchRef = useRef<HTMLInputElement | null>(null)
    const rowRefs = useRef(new Map<string, HTMLButtonElement | null>())

    const agentsQuery = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agents = useMemo<Workflow[]>(() => agentsQuery.data ?? [], [agentsQuery.data])
    const failed = agentsQuery.isError && agents.length === 0

    // Name AND description: an agent is often easier to recall by what it does ("posts to
    // #news") than by what someone called it.
    const matched = useMemo(() => {
        const term = query.trim().toLowerCase()
        if (!term) return agents
        return agents.filter((agent) =>
            `${agentLabel(agent)} ${agentDescription(agent)}`.toLowerCase().includes(term),
        )
    }, [agents, query])

    const noMatch = agents.length > 0 && matched.length === 0

    // A frame late, because on the opening frame a popover's content is still being positioned
    // — and Radix's own focus lands on the content wrapper, which the host prevents.
    useEffect(() => {
        if (!autoFocusSearch) return
        const frame = requestAnimationFrame(() => searchRef.current?.focus())
        return () => cancelAnimationFrame(frame)
    }, [autoFocusSearch])

    const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== "ArrowDown") return
        event.preventDefault()
        const first = matched[0]?.id
        if (first) rowRefs.current.get(first)?.focus()
    }

    const onRowKeyDown = (index: number) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        event.preventDefault()
        const step = event.key === "ArrowDown" ? 1 : -1
        const next = index + step
        if (next < 0) {
            searchRef.current?.focus()
            return
        }
        const target = matched[next]?.id
        if (target) rowRefs.current.get(target)?.focus()
    }

    return (
        <>
            {/* A 20px box, not the rows' 28px chip width: a 14px glass centred in 28px read
                as a gap between icon and field, and a search field is not a row. */}
            <label className="flex items-center gap-2 border-0 border-b border-solid border-border-muted px-3 py-2">
                <span className="flex w-5 shrink-0 items-center justify-center">
                    <MagnifyingGlass size={14} aria-hidden className="text-muted-foreground" />
                </span>
                <input
                    ref={searchRef}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    onKeyDown={onSearchKeyDown}
                    className="box-border w-full appearance-none border-0 bg-transparent p-0 font-[inherit] text-label text-foreground outline-none placeholder:text-muted-foreground"
                />
            </label>

            <div
                role="listbox"
                aria-label={searchPlaceholder}
                className="flex max-h-72 flex-col overflow-y-auto p-1"
            >
                {failed ? (
                    <AgentPickerNote role="alert" title={t("entityUi.agentPicker.loadFailed")} />
                ) : agentsQuery.isPending ? (
                    // The rows' own geometry: the list takes its place without a shift.
                    <div role="status" aria-busy aria-label={searchPlaceholder}>
                        {["w-28", "w-36", "w-24"].map((width) => (
                            <span key={width} className="flex h-8 items-center gap-2 px-2">
                                <SkeletonBlock shape="mark" className="size-5 shrink-0" />
                                <SkeletonBlock className={`h-3 ${width}`} />
                            </span>
                        ))}
                    </div>
                ) : agents.length === 0 ? (
                    // Two facts: a project with no agents, and a search that matched none of them.
                    <AgentPickerNote
                        role="status"
                        title={t("entityUi.agentPicker.noAgentsYet")}
                        body={t("entityUi.agentPicker.noAgentsYetBody")}
                    />
                ) : matched.length === 0 ? (
                    <AgentPickerNote
                        role="status"
                        title={t("entityUi.agentPicker.noAgentsMatch", {query: query.trim()})}
                    />
                ) : (
                    matched.map((agent, index) => {
                        if (!agent.id) return null
                        const id = String(agent.id)
                        const selected = selectedIds.includes(id)
                        return (
                            <AgentPickerRow
                                key={id}
                                agent={agent}
                                selected={selected}
                                trailing={
                                    pendingId === id ? (
                                        <Spinner size="small" className="shrink-0" />
                                    ) : undefined
                                }
                                rowRef={(node) => {
                                    rowRefs.current.set(id, node)
                                }}
                                onKeyDown={onRowKeyDown(index)}
                                onSelect={() => onSelect(id)}
                            />
                        )
                    })
                )}
            </div>

            {failed || noMatch || onCreateAgent ? (
                <div className="flex flex-col border-0 border-t border-solid border-border-muted p-1">
                    {failed ? (
                        <AgentPickerAction
                            icon={<ArrowClockwise aria-hidden size={16} />}
                            label={t("common.retry")}
                            busy={agentsQuery.isFetching}
                            onSelect={() => {
                                invalidateWorkflowsListCache()
                                // This row leaves when the agents are there.
                                searchRef.current?.focus()
                            }}
                        />
                    ) : null}
                    {noMatch ? (
                        <AgentPickerAction
                            icon={<X aria-hidden size={16} />}
                            label={t("entityUi.agentPicker.clearSearch")}
                            onSelect={() => {
                                setQuery("")
                                searchRef.current?.focus()
                            }}
                        />
                    ) : null}
                    {onCreateAgent ? (
                        <AgentPickerAction
                            icon={<Plus aria-hidden size={16} />}
                            label={creating ? (creatingLabel ?? createLabel) : createLabel}
                            busy={creating}
                            onSelect={onCreateAgent}
                        />
                    ) : null}
                </div>
            ) : null}
        </>
    )
}

/**
 * The one way to choose an agent.
 *
 * Every surface that binds an agent — an automation, a composer, a panel — opens THIS, so the
 * search, the ordering, the glyphs and the "New agent" affordance cannot drift between them.
 * A row is the agent's Mark and its name; what it does is the row's hover text.
 *
 * It fetches its own agents. A picker whose host has to hand it a list is a picker every host
 * gets to populate differently, which is the drift this component exists to end.
 *
 * A Popover rather than a Select: a select's built-in typeahead competes with the search field
 * for every keystroke, the same reason `@agenta/ui/filter-menu` is built this way.
 */
export const AgentPicker = ({
    value = null,
    onChange,
    disabled = false,
    trigger = "field",
    onCreateAgent,
    createLabel: createLabelProp,
    placeholder: placeholderProp,
    searchPlaceholder: searchPlaceholderProp,
    fallbackName = null,
    triggerAriaLabel: triggerAriaLabelProp,
    invalid = false,
    triggerClassName,
    contentClassName,
    side = "bottom",
    align = "start",
}: AgentPickerProps) => {
    const t = useT(agentPickerCatalog)
    const createLabel = createLabelProp ?? t("entityUi.agentPicker.newAgent")
    const placeholder = placeholderProp ?? t("entityUi.agentPicker.pickAnAgent")
    const searchPlaceholder = searchPlaceholderProp ?? t("entityUi.agentPicker.searchAgents")
    const triggerAriaLabel = triggerAriaLabelProp ?? t("entityUi.agentPicker.agent")
    const [open, setOpen] = useState(false)

    const agentsQuery = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agents = useMemo<Workflow[]>(() => agentsQuery.data ?? [], [agentsQuery.data])

    const selected = useMemo(
        () => agents.find((agent) => agent.id === value) ?? null,
        [agents, value],
    )
    const selectedLabel = selected ? agentLabel(selected) : (fallbackName ?? null)
    // A bound agent whose name has not arrived is not "nothing picked": the placeholder would
    // invite a choice that was already made. Fetching, not pending: a disabled query (no
    // project yet) is pending forever, and a refetch after an invalidation is pending never.
    const resolving = Boolean(value) && !selectedLabel && agentsQuery.isFetching === true
    const labelNode = resolving ? (
        <SkeletonBlock active className="h-3.5 w-36" />
    ) : (
        (selectedLabel ?? placeholder)
    )
    const selectedIds = useMemo(() => (value ? [value] : []), [value])

    const pick = useCallback(
        (agentId: string) => {
            onChange(agentId)
            setOpen(false)
        },
        [onChange],
    )
    const create = useCallback(() => {
        setOpen(false)
        onCreateAgent?.()
    }, [onCreateAgent])

    const triggerNode =
        trigger === "pill" ? (
            <button
                type="button"
                aria-label={triggerAriaLabel}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-invalid={invalid || undefined}
                disabled={disabled}
                // `cn`, not a join: a host's `triggerClassName` has to be able to REPLACE a
                // utility (a composer wants no fill), and plain concatenation leaves that to
                // stylesheet order.
                className={cn(
                    "box-border cursor-pointer appearance-none border-0 font-[inherit]",
                    "inline-flex min-w-0 items-center gap-2 rounded-md bg-secondary px-2 py-1",
                    "text-label text-foreground outline-none focus-ring",
                    "transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out)]",
                    "hover:bg-accent disabled:cursor-default",
                    triggerClassName,
                )}
            >
                <AgentChip workflowId={value} size={20} />
                <span className="flex min-w-0 items-center truncate">{labelNode}</span>
                <CaretDown
                    aria-hidden
                    size={12}
                    className="ag-caret shrink-0 text-muted-foreground"
                />
            </button>
        ) : (
            // Same geometry as the app's own Select trigger, so this sits level with the fields
            // around it rather than announcing itself as a different kind of control.
            <button
                type="button"
                aria-label={triggerAriaLabel}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-invalid={invalid || undefined}
                disabled={disabled}
                className={cn(
                    "box-border border-solid font-[inherit]",
                    "flex w-full cursor-pointer items-center justify-between gap-1 border text-left",
                    "px-input py-input-y text-field-md rounded-md text-foreground",
                    "bg-background border-border outline-none",
                    "transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out)]",
                    "hover:border-border-strong focus-ring-field",
                    "data-[state=open]:border-foreground",
                    // Read-only reads as read-only: dimmed, no hover border, no caret. A bound
                    // agent that looked pickable invited a tap that did nothing.
                    "disabled:cursor-default disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:hover:border-border",
                    // The same error treatment the app's own Select trigger wears.
                    "aria-[invalid=true]:border-destructive",
                    triggerClassName,
                )}
            >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                    <AgentChip workflowId={value} size={20} />
                    <span
                        className={[
                            "flex min-w-0 items-center truncate",
                            selectedLabel || resolving ? "" : "text-muted-foreground",
                        ].join(" ")}
                    >
                        {labelNode}
                    </span>
                </span>
                {disabled ? null : (
                    <CaretDown
                        aria-hidden
                        size={12}
                        className="ag-caret shrink-0 text-muted-foreground"
                    />
                )}
            </button>
        )

    return (
        <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
            <PopoverTrigger asChild>{triggerNode}</PopoverTrigger>
            <PopoverContent
                side={side}
                align={align}
                sideOffset={6}
                aria-label={triggerAriaLabel}
                className={[
                    "flex w-popover-md max-w-[calc(100vw-2rem)] flex-col gap-0 p-0",
                    contentClassName,
                ]
                    .filter(Boolean)
                    .join(" ")}
                // Radix focuses the content wrapper on open, which beats an input's own
                // `autoFocus`; the panel takes the caret itself, a frame late.
                onOpenAutoFocus={(event) => event.preventDefault()}
            >
                <AgentPickerPanel
                    selectedIds={selectedIds}
                    onSelect={pick}
                    searchPlaceholder={searchPlaceholder}
                    onCreateAgent={onCreateAgent ? create : undefined}
                    createLabel={createLabel}
                />
            </PopoverContent>
        </Popover>
    )
}
