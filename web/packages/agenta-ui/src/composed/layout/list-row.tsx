import {useId, useState, type ComponentProps, type MouseEvent, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {CircleNotchIcon, LockSimpleIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {useSwapsIn} from "../../foundation/hooks/useSwapsIn"
import {useIsCompactWindow, useIsTouch} from "../../foundation/hooks/useWindowMatch"
import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {CaretRightIcon} from "../../icons/centred-icons"
import {DotsIcon} from "../../icons/dots-icons"
import {Button} from "../../primitives/button"
import {Checkbox} from "../../primitives/checkbox"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {HeightCollapse} from "../../primitives/height-collapse"
import {SkeletonBlock} from "../../primitives/skeleton"
import {Switch} from "../../primitives/switch"
import {LoadingButton} from "../controls/loading-button"
import {RowMenuItems, type RowMenuItem} from "../controls/row-menu"
import {RowBadgeView, type RowBadge} from "../feedback/row-badge"
import {SimpleTooltip} from "../feedback/simple-tooltip"

import {useListLines, useMenusAtRest} from "./list-group"
import {PART} from "./part-metrics"

export type ListRowEnd =
    /** `wideOnly`: a person's email. It gives its room to a long name, and is not drawn at the phone size. */
    | {kind: "value"; text: string; mono?: boolean; wideOnly?: boolean; badge?: RowBadge}
    | {kind: "badge"; badge: RowBadge}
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

/** A 24px icon in its own place at the row's end (see `RowSlot`). */
export interface ListRowAction {
    key: string
    label: string
    icon: ReactNode
    onSelect: () => void
    busy?: boolean
    disabledReason?: string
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
    /** Null only with `nameLoading`, when nothing readable is stored: a bar takes its place. */
    title: string | null
    /**
     * The item is in the configuration and only its name and Mark load. The row stays and works,
     * with `title` as the stored name and a skeleton Mark; the loaded ones fade in.
     */
    nameLoading?: boolean
    /** A chip beside the title (a connection's scope). */
    titleChip?: ReactNode
    /** The title says what to do, not what is set ("Choose a model"). */
    mutedTitle?: boolean
    mono?: boolean
    /** 1: a one-line row in a two-line list. */
    lines?: 1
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
        /** The button's name for a screen reader; its tooltip is always "More actions". */
        label: string
        items: readonly RowMenuItem[]
        disabledReason?: string
        panel?: ReactNode
    }
    selected?: boolean
    /** 50%, no press, and why as a tooltip. */
    disabledReason?: string
    /** Something dragged is over the row. */
    dropOver?: boolean
    /** For `PanePage`'s `focusName`: the row that opened a page of its own. */
    focusKey?: string
    /** Opens in place under the row: child rows, or a form. */
    expand?: {open: boolean; children: ReactNode}
}

/** The one row of the pane. Its right side is a union, so two states never show together. */
export function ListRow({
    mark,
    title,
    nameLoading = false,
    titleChip,
    mutedTitle,
    mono,
    lines: ownLines,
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
    dropOver = false,
    focusKey,
    expand,
}: ListRowProps) {
    const t = useT(commonCatalog)
    const listLines = useListLines()
    const lines = ownLines ?? listLines
    const nameSwapsIn = useSwapsIn(nameLoading)
    const checkboxId = useId()
    const busy = end?.kind === "busy"
    const press =
        disabledReason || busy
            ? undefined
            : (onOpen ?? onPick ?? (trigger ? () => undefined : undefined))
    const error = end?.kind === "error" ? end.text : undefined
    const second = error ?? meta
    const pressable = Boolean(press) || Boolean(checkbox && !disabledReason)
    const slotsAtRest = useSlotsAtRest()
    const atRest = useMenusAtRest() || slotsAtRest
    const opens = Boolean(onOpen) && !disabledReason
    const hasMenu = Boolean(menu && menu.items.length > 0)
    // A value or a badge gives its place to the buttons and the caret while the row is hovered.
    const gives =
        !atRest && (end?.kind === "value" || end?.kind === "badge") && !canPress(end.badge)
    const caret = opens && !atRest && !preview && (gives || !end)
    const swaps = gives && (actions.length > 0 || hasMenu || caret)
    const hidden = swaps ? tooltipOf(end?.badge) : undefined
    const hint = disabledReason ?? tooltip ?? hidden ?? (lines === 2 ? undefined : meta)

    const titleClass = cn(
        "block min-w-0 truncate",
        PART.rowTitle,
        mutedTitle ? "text-muted-foreground" : "text-foreground",
        mono && "font-mono",
        nameSwapsIn && "ag-pane-swap",
    )
    // One line: its text and its value share the middle of the row, and one baseline.
    const oneLine = !preview && !(second && (error || lines === 2))
    // The second line of these shows only at the phone size, so the title moves up only above it.
    const phoneTwo = oneLine && Boolean(second) && lines === "phone-2"
    // In its own box: `translate` on the button would shrink the area that opens the row.
    const text =
        title === null ? (
            <SkeletonBlock className="my-1 h-3 w-28" />
        ) : (
            <span
                className={cn(
                    "block truncate",
                    oneLine && !mono && LIFT.body,
                    phoneTwo && "part-small:[translate:none]",
                )}
            >
                {title}
            </span>
        )
    const COVER =
        "after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
    const name = press ? (
        <button
            type="button"
            data-row-press=""
            aria-current={selected ? "true" : undefined}
            aria-label={title === null ? t("common.loading") : undefined}
            onClick={press}
            {...trigger}
            className={cn(
                titleClass,
                "cursor-pointer border-0 bg-transparent p-0 text-left font-[inherit] outline-none",
                mono && "font-mono",
                COVER,
            )}
        >
            {text}
        </button>
    ) : checkbox ? (
        <label htmlFor={checkboxId} className={cn(titleClass, "cursor-pointer", COVER)}>
            {text}
        </label>
    ) : (
        <span className={titleClass}>{text}</span>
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
                "group/row relative box-border flex min-w-0 items-center",
                // A row of a group ends at its line; a flat one stands alone.
                "in-data-[variant=flat]:rounded-md",
                preview ? PART.rowPadPreview : PART.rowPad,
                PART.row[lines === 2 ? 2 : 1],
                lines === "phone-2" && "part-small:min-h-13",
                (pressable || actions.length > 0 || hasMenu) && "ag-menu-row",
                selected && "bg-selected",
                dropOver && "bg-accent ring-2 ring-inset ring-ring",
                disabledReason && "opacity-50",
            )}
        >
            {checkbox ? (
                <Checkbox
                    id={checkboxId}
                    checked={checkbox.checked}
                    disabled={Boolean(disabledReason)}
                    onCheckedChange={(next) => checkbox.onChange(next === true)}
                    // The row is dimmed already.
                    className="relative z-1 shrink-0 disabled:data-[state=checked]:opacity-100"
                />
            ) : null}
            {mark ? (
                <span
                    aria-hidden
                    data-slot="row-mark"
                    className={cn(
                        "flex shrink-0",
                        // Centred on the first line.
                        preview && "mt-[1.55px] self-start",
                        nameSwapsIn && "ag-pane-swap",
                    )}
                >
                    {nameLoading ? <SkeletonBlock shape="mark" className={PART.mark} /> : mark}
                </span>
            ) : null}
            {/* Below the row: above the first row it covers the label's search field. */}
            <SimpleTooltip title={hint} side="bottom">
                <div
                    className={cn(
                        "flex min-w-0 flex-col",
                        end?.kind === "value" && end.wideOnly ? "flex-auto" : "flex-1",
                        preview && "pt-0.75",
                    )}
                >
                    {titleChip ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                            {name}
                            {titleChip}
                        </span>
                    ) : (
                        name
                    )}
                    {preview ? (
                        <span
                            className={cn(
                                "line-clamp-3 whitespace-pre-line text-muted-foreground",
                                PART.rowPreview,
                            )}
                        >
                            {preview}
                        </span>
                    ) : null}
                    {second && (error || lines !== 1) ? (
                        <span
                            role={error ? "alert" : undefined}
                            className={cn(
                                "min-w-0",
                                PART.rowMeta,
                                error
                                    ? "text-destructive"
                                    : // A phone has no tooltip: what does not fit goes on a second line.
                                      "truncate text-muted-foreground in-data-[part-size=phone]:line-clamp-2 in-data-[part-size=phone]:whitespace-normal",
                                !error &&
                                    lines === "phone-2" &&
                                    "hidden part-small:block in-data-[part-size=phone]:[display:-webkit-box]",
                            )}
                        >
                            {second}
                        </span>
                    ) : null}
                </div>
            </SimpleTooltip>
            <RowTail
                end={end}
                swaps={swaps}
                valueLift={
                    // The value of a phone's row is 13px beside a 15px name.
                    oneLine
                        ? cn(
                              LIFT.body,
                              "in-data-[part-size=phone]:[translate:0_calc(-1*var(--lift-meta))]",
                          )
                        : LIFT.label
                }
            >
                {actions.map((action) => (
                    <RowAction key={action.key} action={action} />
                ))}
                {menu?.panel}
                {menu && hasMenu ? <RowMenu {...menu} /> : null}
                {caret ? (
                    <RowSlot>
                        <CaretRightIcon
                            aria-hidden
                            className="pointer-events-none m-1.25 size-3.5 text-muted-foreground"
                        />
                    </RowSlot>
                ) : null}
            </RowTail>
        </div>
    )
    return (
        <div data-group-row="" data-focus-key={focusKey} className="min-w-0 border-0">
            {line}
            {expand ? (
                <HeightCollapse open={expand.open} lazy fade>
                    {expand.children}
                </HeightCollapse>
            ) : null}
        </div>
    )
}

/** A touch host (a coarse pointer or a phone window) has no hover. A narrow pane still has it. */
function useSlotsAtRest() {
    const touch = useIsTouch()
    const phone = useIsCompactWindow()
    return touch || phone
}

/** The scope's chip opens a popover, so it keeps its place under the pointer. */
const canPress = (badge: RowBadge | undefined) => badge?.kind === "scope" && !!badge.scope.change

const tooltipOf = (badge: RowBadge | undefined) =>
    badge?.kind === "scope" ? badge.scope.tooltip : badge?.tooltip

/** The right side: the end, then the slots. With `swaps` both have one place, as wide as the wider. */
function RowTail({
    end,
    swaps,
    valueLift,
    children,
}: {
    end: ListRowEnd | undefined
    swaps: boolean
    valueLift: string
    children: ReactNode
}) {
    if (end?.kind !== "value" && end?.kind !== "badge")
        return (
            <>
                <RowEnd end={end} valueLift={valueLift} />
                {children}
            </>
        )
    return (
        <span
            className={cn(
                "group/tail items-center",
                swaps
                    ? "grid grid-cols-[minmax(0,1fr)] justify-items-end [&>*]:[grid-area:1/1]"
                    : "flex gap-2",
                end.kind === "badge"
                    ? "shrink-0"
                    : end.wideOnly
                      ? "min-w-12 shrink-[999] part-small:min-w-0 part-small:shrink-0"
                      : cn("min-w-0", end.badge ? "max-w-[70%]" : "max-w-[50%]"),
            )}
        >
            <span
                className={cn(
                    "flex min-w-0 max-w-full items-center gap-2",
                    swaps && [
                        "transition-opacity duration-[var(--duration-fast)] motion-reduce:transition-none",
                        "group-hover/row:pointer-events-none group-hover/row:opacity-0 group-focus-within/row:opacity-0",
                        "group-has-[[aria-busy=true]]/tail:opacity-0 group-has-[[aria-expanded=true]]/tail:opacity-0",
                    ],
                )}
            >
                <RowEnd end={end} valueLift={valueLift} />
            </span>
            <span
                className={cn(
                    "flex shrink-0 items-center",
                    swaps ? "gap-0.5" : "gap-2 empty:hidden",
                )}
            >
                {children}
            </span>
        </span>
    )
}

/**
 * The place of a bin, a ··· or the caret: it always takes its width. What it holds shows at rest on
 * a touch host and where the list says so (`atRest`). Else it shows on hover and focus, while it
 * works and while its menu is open.
 */
function RowSlot({atRest = false, children}: {atRest?: boolean; children: ReactNode}) {
    const slotsAtRest = useSlotsAtRest()
    const shown = atRest || slotsAtRest
    return (
        <span
            className={cn(
                "relative z-1 inline-flex shrink-0",
                !shown &&
                    "opacity-0 transition-opacity duration-[var(--duration-fast)] group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[aria-busy=true]]:opacity-100 has-[[aria-expanded=true]]:opacity-100 motion-reduce:transition-none",
            )}
        >
            {children}
        </span>
    )
}

function RowMenu({label, items, disabledReason}: NonNullable<ListRowProps["menu"]>) {
    const t = useT(uiControlsCatalog)
    const [open, setOpen] = useState(false)
    const atRest = useMenusAtRest()
    return (
        <RowSlot atRest={atRest}>
            <DropdownMenu open={open} onOpenChange={setOpen}>
                <SimpleTooltip
                    title={t("ui.controls.moreActions")}
                    className={open ? "hidden" : undefined}
                >
                    <span className="inline-flex">
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon-compact"
                                className="size-control-xs"
                                aria-label={label}
                            >
                                <DotsIcon aria-hidden />
                            </Button>
                        </DropdownMenuTrigger>
                    </span>
                </SimpleTooltip>
                <DropdownMenuContent align="end" className="min-w-50">
                    <RowMenuItems items={items} disabledReason={disabledReason} />
                </DropdownMenuContent>
            </DropdownMenu>
        </RowSlot>
    )
}

function RowAction({action}: {action: ListRowAction}) {
    return (
        <RowSlot>
            <LoadingButton
                variant="ghost"
                size="icon-compact"
                className="size-control-xs"
                aria-label={action.label}
                tooltip={action.label}
                disabledReason={action.disabledReason}
                loading={action.busy}
                onClick={action.onSelect}
            >
                {action.icon}
            </LoadingButton>
        </RowSlot>
    )
}

function EndBadge({badge}: {badge: RowBadge | undefined}) {
    return badge ? (
        <span className="relative z-1 inline-flex shrink-0">
            <RowBadgeView badge={badge} />
        </span>
    ) : null
}

/** A 28px button in the row's line; its 44px in a narrow pane does not make the row higher. */
const ROW_BUTTON = "relative z-1 -mr-0.5 shrink-0 in-data-[part-size=narrow]:-my-1"

function RowEnd({end, valueLift}: {end: ListRowEnd | undefined; valueLift: string}) {
    if (!end) return null
    switch (end.kind) {
        case "value":
            return (
                <>
                    <span
                        title={end.text}
                        className={cn(
                            "mr-1 min-w-0 truncate text-muted-foreground",
                            PART.rowValue,
                            end.mono ? "font-mono text-code-sm" : valueLift,
                            end.wideOnly && "part-small:hidden",
                        )}
                    >
                        {end.text}
                    </span>
                    <EndBadge badge={end.badge} />
                </>
            )
        case "badge":
            return <EndBadge badge={end.badge} />
        case "switch":
            return (
                <>
                    <EndBadge badge={end.badge} />
                    <SimpleTooltip title={end.disabledReason}>
                        <span className="relative z-1 mr-0.5 inline-flex shrink-0">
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
                    <LoadingButton
                        variant="ghost"
                        size="sm"
                        className={ROW_BUTTON}
                        loading={end.busy}
                        disabledReason={end.disabledReason}
                        onClick={end.onSelect}
                    >
                        {end.label}
                    </LoadingButton>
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
                <>
                    <WarningCircleIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
                    <LoadingButton
                        variant="ghost"
                        size="sm"
                        className={ROW_BUTTON}
                        loading={end.action.busy}
                        onClick={end.action.onSelect}
                    >
                        {end.action.label}
                    </LoadingButton>
                </>
            ) : null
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
