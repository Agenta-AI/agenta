import {useId, type ComponentProps, type MouseEvent, type ReactNode} from "react"

import {
    CaretRightIcon,
    CircleNotchIcon,
    LockSimpleIcon,
    WarningCircleIcon,
} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {DotsIcon} from "../../icons/dots-icons"
import {Button} from "../../primitives/button"
import {Checkbox} from "../../primitives/checkbox"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {HeightCollapse} from "../../primitives/height-collapse"
import {Switch} from "../../primitives/switch"
import {LoadingButton} from "../controls/loading-button"
import {RowMenuItems, type RowMenuItem} from "../controls/row-menu"
import {RowBadgeView, type RowBadge} from "../feedback/row-badge"
import {SimpleTooltip} from "../feedback/simple-tooltip"

import {useListLines} from "./list-group"
import {PART} from "./part-metrics"

export type ListRowEnd =
    /** `wideOnly`: not drawn at the phone size (a person's email). */
    | {kind: "value"; text: string; mono?: boolean; wideOnly?: boolean; badge?: RowBadge}
    /** `hoverAction` takes the badge's place on hover and focus, and shows beside it on touch. */
    | {kind: "badge"; badge: RowBadge; hoverAction?: ListRowAction}
    | {
          kind: "switch"
          label: string
          checked: boolean
          onChange: (next: boolean) => void
          disabledReason?: string
          badge?: RowBadge
      }
    /** A borderless select or menu trigger of the caller. */
    | {kind: "control"; node: ReactNode; badge?: RowBadge}
    | {
          kind: "action"
          label: string
          onSelect: () => void
          busy?: boolean
          disabledReason?: string
          badge?: RowBadge
      }
    /** "busy" blocks the row; a "running" row (a live session) still opens. */
    | {kind: "busy" | "running"; label: string}
    /** The text takes the second line, in every list. */
    | {kind: "error"; text: string; action?: {label: string; onSelect: () => void; busy?: boolean}}
    | {kind: "locked"; reason: string}

/** A 24px icon at the row's end, on hover and focus; always on touch. */
export interface ListRowAction {
    key: string
    label: string
    icon: ReactNode
    onSelect: () => void
    busy?: boolean
    disabledReason?: string
    /** Show it at rest too. */
    always?: boolean
}

/** What the whole row does: a view opens (a caret), or the row picks something (no caret). */
type ListRowPress =
    | {onOpen: (() => void) | undefined; onPick?: never; checkbox?: never; trigger?: never}
    | {onPick: (() => void) | undefined; onOpen?: never; checkbox?: never; trigger?: never}
    | {
          checkbox: {checked: boolean | "indeterminate"; onChange: (next: boolean) => void}
          onOpen?: never
          onPick?: never
          trigger?: never
      }
    /** The row opens a popover: the props its `asChild` trigger hands down. */
    | {trigger: ComponentProps<"button">; onOpen?: never; onPick?: never; checkbox?: never}
    | {onOpen?: never; onPick?: never; checkbox?: never; trigger?: never}

export type ListRowProps = ListRowPress & {
    /** The Mark at 24px (an `IconTile`, a logo, a person's `AvatarBox`). */
    mark?: ReactNode
    title: string
    /** A chip beside the title (a connection's scope). */
    titleChip?: ReactNode
    /** The title says what to do, not what is set ("Choose a model"). */
    mutedTitle?: boolean
    mono?: boolean
    /** The second line. In a one-line list it is the row's tooltip. */
    meta?: ReactNode
    /** Up to three clamped lines under the title (AGENTS.md). */
    preview?: string
    /** The hover text, in place of `meta`. */
    tooltip?: ReactNode
    end?: ListRowEnd
    actions?: readonly ListRowAction[]
    /** Rows of a ··· button after `actions`. `panel`: what one of its rows opens, at the button. */
    menu?: {
        label: string
        items: readonly RowMenuItem[]
        disabledReason?: string
        panel?: ReactNode
    }
    selected?: boolean
    /** 50%, no press, and why as a tooltip. */
    disabledReason?: string
    /** Dims the Mark and the text of a row that is switched off. */
    inactive?: boolean
    /** Something dragged is over the row. */
    dropOver?: boolean
    /** One step in, under a parent row. */
    nested?: boolean
    /** Opens in place under the row: child rows, or a form. */
    expand?: {open: boolean; children: ReactNode}
}

/** The one row of the pane. Its right side is a union, so two states never show together. */
export function ListRow({
    mark,
    title,
    titleChip,
    mutedTitle,
    mono,
    meta,
    preview,
    tooltip,
    end,
    actions = [],
    menu,
    onOpen,
    onPick,
    checkbox,
    trigger,
    selected = false,
    disabledReason,
    inactive = false,
    dropOver = false,
    nested = false,
    expand,
}: ListRowProps) {
    const lines = useListLines()
    const checkboxId = useId()
    const busy = end?.kind === "busy"
    const press =
        disabledReason || busy
            ? undefined
            : (onOpen ?? onPick ?? (trigger ? () => undefined : undefined))
    const error = end?.kind === "error" ? end.text : undefined
    const second = error ?? meta
    const pressable = Boolean(press) || Boolean(checkbox && !disabledReason)
    const hint = disabledReason ?? tooltip ?? (lines === 2 ? undefined : meta)

    const titleClass = cn(
        "block min-w-0 truncate text-label font-medium leading-5",
        mutedTitle ? "text-muted-foreground" : "text-foreground",
        mono && "font-mono",
    )
    const COVER =
        "after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
    const name = press ? (
        <button
            type="button"
            data-row-press=""
            aria-current={selected ? "true" : undefined}
            onClick={press}
            {...trigger}
            className={cn(
                titleClass,
                "cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] outline-none",
                mono && "font-mono",
                COVER,
            )}
        >
            {title}
        </button>
    ) : checkbox ? (
        <label htmlFor={checkboxId} className={cn(titleClass, "cursor-pointer", COVER)}>
            {title}
        </label>
    ) : (
        <span className={titleClass}>{title}</span>
    )

    // The badge sits over the row's button; a click on it still opens the row.
    const pressFromBadge = (event: MouseEvent<HTMLDivElement>) => {
        const target = event.target
        if (!press || !(target instanceof Element) || !event.currentTarget.contains(target)) return
        if (!target.closest("button,a,input,label")) press()
    }

    const line = (
        <div
            data-slot="list-row"
            onClick={pressFromBadge}
            data-selected-row={selected || undefined}
            aria-busy={busy || undefined}
            aria-disabled={disabledReason ? true : undefined}
            className={cn(
                "group/row relative box-border flex min-w-0 items-center rounded-sm",
                PART.rowPad,
                PART.row[lines === 2 ? 2 : 1],
                lines === "phone-2" && "in-data-[part-size=phone]:min-h-row-double",
                pressable && "ag-menu-row",
                selected && "bg-selected",
                dropOver && "bg-accent ring-2 ring-inset ring-ring",
                disabledReason && "opacity-50",
                nested && "pl-10",
            )}
        >
            {checkbox ? (
                <Checkbox
                    id={checkboxId}
                    checked={checkbox.checked}
                    disabled={Boolean(disabledReason)}
                    onCheckedChange={(next) => checkbox.onChange(next === true)}
                    className="relative z-1 shrink-0"
                />
            ) : null}
            {mark ? (
                <span
                    aria-hidden
                    className={cn(
                        "flex shrink-0",
                        preview && "self-start pt-0.5",
                        inactive && "opacity-50",
                    )}
                >
                    {mark}
                </span>
            ) : null}
            <SimpleTooltip title={hint}>
                <div className={cn("flex min-w-0 flex-1 flex-col", inactive && "opacity-50")}>
                    {titleChip ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                            {name}
                            {titleChip}
                        </span>
                    ) : (
                        name
                    )}
                    {preview ? (
                        <span className="line-clamp-3 whitespace-pre-line text-meta text-muted-foreground">
                            {preview}
                        </span>
                    ) : null}
                    {second && (error || lines !== 1) ? (
                        <span
                            role={error ? "alert" : undefined}
                            className={cn(
                                "min-w-0 text-meta",
                                error ? "text-destructive" : "truncate text-muted-foreground",
                                !error &&
                                    lines === "phone-2" &&
                                    "hidden in-data-[part-size=phone]:block",
                            )}
                        >
                            {second}
                        </span>
                    ) : null}
                </div>
            </SimpleTooltip>
            <RowEnd end={end} />
            {actions.map((action) => (
                <RowAction key={action.key} action={action} />
            ))}
            {menu?.panel}
            {menu && menu.items.length > 0 ? (
                <DropdownMenu>
                    <SimpleTooltip title={menu.label}>
                        <span className="relative z-1 inline-flex shrink-0">
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon-compact"
                                    className="size-control-xs"
                                    aria-label={menu.label}
                                >
                                    <DotsIcon aria-hidden />
                                </Button>
                            </DropdownMenuTrigger>
                        </span>
                    </SimpleTooltip>
                    <DropdownMenuContent align="end">
                        <RowMenuItems items={menu.items} disabledReason={menu.disabledReason} />
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
            {onOpen && !disabledReason ? (
                <CaretRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ) : null}
        </div>
    )
    return (
        <div data-group-row="" className="min-w-0 border-0">
            {line}
            {expand ? (
                <HeightCollapse open={expand.open} lazy fade>
                    {expand.children}
                </HeightCollapse>
            ) : null}
        </div>
    )
}

const REVEAL =
    "opacity-0 transition-opacity duration-[var(--duration-fast)] focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[aria-busy=true]]:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none"

function RowAction({action, className}: {action: ListRowAction; className?: string}) {
    const off = Boolean(action.disabledReason)
    return (
        <span
            className={cn("relative z-1 inline-flex shrink-0", !action.always && REVEAL, className)}
        >
            <SimpleTooltip title={action.disabledReason ?? action.label}>
                <LoadingButton
                    variant="ghost"
                    size="icon-compact"
                    className={cn("size-control-xs", off && "opacity-50")}
                    aria-label={action.label}
                    aria-disabled={off || undefined}
                    loading={action.busy}
                    onClick={off ? undefined : action.onSelect}
                >
                    {action.icon}
                </LoadingButton>
            </SimpleTooltip>
        </span>
    )
}

function EndBadge({badge}: {badge: RowBadge | undefined}) {
    return badge ? (
        <span className="relative z-1 inline-flex shrink-0">
            <RowBadgeView badge={badge} />
        </span>
    ) : null
}

function RowEnd({end}: {end: ListRowEnd | undefined}) {
    if (!end) return null
    switch (end.kind) {
        case "value":
            return (
                <>
                    <span
                        title={end.text}
                        className={cn(
                            "min-w-0 max-w-[50%] truncate text-label text-muted-foreground",
                            end.mono && "font-mono text-code-sm",
                            end.wideOnly && "in-data-[part-size=phone]:hidden",
                        )}
                    >
                        {end.text}
                    </span>
                    <EndBadge badge={end.badge} />
                </>
            )
        case "badge":
            if (!end.hoverAction) return <EndBadge badge={end.badge} />
            return (
                // One cell for both, so the row does not move when they swap.
                <span className="grid shrink-0 items-center justify-items-end pointer-coarse:flex pointer-coarse:gap-1">
                    <span className="col-start-1 row-start-1 transition-opacity duration-[var(--duration-fast)] group-hover/row:opacity-0 group-focus-within/row:opacity-0 pointer-coarse:!opacity-100 motion-reduce:transition-none">
                        <EndBadge badge={end.badge} />
                    </span>
                    <RowAction action={end.hoverAction} className="col-start-1 row-start-1" />
                </span>
            )
        case "switch":
            return (
                <>
                    <EndBadge badge={end.badge} />
                    <SimpleTooltip title={end.disabledReason}>
                        <span className="relative z-1 inline-flex shrink-0">
                            <Switch
                                size="sm"
                                checked={end.checked}
                                onCheckedChange={end.onChange}
                                disabled={Boolean(end.disabledReason)}
                                aria-label={end.label}
                            />
                        </span>
                    </SimpleTooltip>
                </>
            )
        case "control":
            return (
                <>
                    <EndBadge badge={end.badge} />
                    <span className="relative z-1 inline-flex min-w-0 shrink-0">{end.node}</span>
                </>
            )
        case "action":
            return (
                <>
                    <EndBadge badge={end.badge} />
                    <SimpleTooltip title={end.disabledReason}>
                        <LoadingButton
                            variant="ghost"
                            size="xs"
                            className={cn(
                                "relative z-1 shrink-0",
                                end.disabledReason && "opacity-50",
                            )}
                            loading={end.busy}
                            aria-disabled={end.disabledReason ? true : undefined}
                            onClick={end.disabledReason ? undefined : end.onSelect}
                        >
                            {end.label}
                        </LoadingButton>
                    </SimpleTooltip>
                </>
            )
        case "busy":
        case "running":
            return (
                <CircleNotchIcon
                    role="status"
                    aria-label={end.label}
                    className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                />
            )
        case "error":
            return end.action ? (
                <LoadingButton
                    variant="ghost"
                    size="xs"
                    className="relative z-1 shrink-0"
                    loading={end.action.busy}
                    onClick={end.action.onSelect}
                >
                    {end.action.label}
                </LoadingButton>
            ) : (
                <WarningCircleIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
            )
        case "locked":
            return (
                <SimpleTooltip title={end.reason}>
                    <span
                        role="img"
                        aria-label={end.reason}
                        className="relative z-1 inline-flex shrink-0 text-muted-foreground"
                    >
                        <LockSimpleIcon aria-hidden className="size-3.5" />
                    </span>
                </SimpleTooltip>
            )
    }
}
