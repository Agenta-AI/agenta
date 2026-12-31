import type {ReactNode} from "react"

import {PlusIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {Button} from "../../primitives/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {FieldHelp} from "../../primitives/field-help"
import {SkeletonBlock} from "../../primitives/skeleton"
import {SearchInput} from "../controls/input-affix"
import {LoadingButton} from "../controls/loading-button"
import {RowBadgeView, type RowBadge} from "../feedback/row-badge"
import {SimpleTooltip} from "../feedback/simple-tooltip"

import {PART} from "./part-metrics"

export type GroupLabelAction =
    | {kind: "add"; label: string; onSelect: () => void; disabledReason?: string}
    /** A "+" that opens a menu; `children` are `DropdownMenuItem` rows. */
    | {
          kind: "add-menu"
          label: string
          children: ReactNode
          disabledReason?: string
          /** The menu is gone. Prevent the event to keep the focus off the "+". */
          onCloseAutoFocus?: (event: Event) => void
      }
    | {
          kind: "text"
          label: string
          icon?: ReactNode
          onSelect: () => void
          busy?: boolean
          tooltip?: string
          disabledReason?: string
      }

export interface GroupLabelSearch {
    value: string
    onChange: (next: string) => void
    placeholder: string
    loading?: boolean
    disabled?: boolean
}

export interface GroupLabelProps {
    id?: string
    children: string
    /** "field": the dark text of a field's label. Default: muted. */
    tone?: "field"
    /** The text waits for data, or gives its place to the search field (no result). */
    text?: "loading" | "hidden"
    badge?: RowBadge
    /** The "?" tooltip. */
    help?: ReactNode
    search?: GroupLabelSearch
    action?: GroupLabelAction
    level?: 2 | 3 | 4
}

/** The label over a group: its name, a badge, and at the right end a search field or one action. */
export function GroupLabel({
    id,
    children,
    tone,
    text,
    badge,
    help,
    search,
    action,
    level = 3,
}: GroupLabelProps) {
    const Heading = `h${level}` as const
    return (
        <div
            data-slot="group-label"
            className={cn("flex min-w-0 items-center gap-1.5", PART.label)}
        >
            <Heading
                id={id}
                className={cn(
                    "m-0 min-w-0 font-[inherit] text-label font-medium",
                    LIFT.label,
                    tone === "field" ? "text-foreground" : "text-muted-foreground",
                    // Alone on its line it wraps; beside a control it is cut.
                    (search || action) && "truncate",
                    text && "sr-only",
                )}
            >
                {children}
            </Heading>
            {text === "loading" ? <SkeletonBlock className="h-3 w-20" /> : null}
            {badge ? <RowBadgeView badge={badge} roomy /> : null}
            {help ? <FieldHelp label={children}>{help}</FieldHelp> : null}
            {text === "hidden" ? null : <span className="min-w-2 flex-1" />}
            {search ? (
                <SearchInput
                    size={text === "hidden" ? undefined : "compact-search"}
                    className={cn("min-w-0", text === "hidden" ? "flex-1" : "w-50")}
                    value={search.value}
                    onValueChange={search.onChange}
                    placeholder={search.placeholder}
                    aria-label={search.placeholder}
                    loading={search.loading}
                    disabled={search.disabled}
                />
            ) : null}
            {action ? <LabelAction action={action} /> : null}
        </div>
    )
}

/** 20px; its glyph ends at the edge of the group. */
const ADD_CLASS = "-mr-0.75 size-5 shrink-0 rounded-sm"

function LabelAction({action}: {action: GroupLabelAction}) {
    switch (action.kind) {
        case "add":
            return (
                <LoadingButton
                    variant="ghost"
                    size="icon-compact"
                    className={ADD_CLASS}
                    aria-label={action.label}
                    tooltip={action.label}
                    disabledReason={action.disabledReason}
                    onClick={action.onSelect}
                >
                    <PlusIcon aria-hidden className="size-3.5" />
                </LoadingButton>
            )
        case "add-menu":
            return (
                <DropdownMenu>
                    <SimpleTooltip title={action.disabledReason ?? action.label}>
                        <span className="inline-flex shrink-0">
                            <DropdownMenuTrigger asChild disabled={Boolean(action.disabledReason)}>
                                <Button
                                    variant="ghost"
                                    size="icon-compact"
                                    className={ADD_CLASS}
                                    aria-label={action.label}
                                >
                                    <PlusIcon aria-hidden className="size-3.5" />
                                </Button>
                            </DropdownMenuTrigger>
                        </span>
                    </SimpleTooltip>
                    <DropdownMenuContent align="end" onCloseAutoFocus={action.onCloseAutoFocus}>
                        {action.children}
                    </DropdownMenuContent>
                </DropdownMenu>
            )
        case "text":
            return (
                <LoadingButton
                    variant="ghost"
                    size="xs"
                    // 44px in a narrow pane, in a line that stays 24px: nothing moves when it comes or goes.
                    className="shrink-0 in-data-[part-size=narrow]:-my-2.5"
                    loading={action.busy}
                    disabledReason={action.disabledReason}
                    tooltip={action.tooltip}
                    onClick={action.onSelect}
                >
                    {action.icon}
                    {action.label}
                </LoadingButton>
            )
    }
}
