import * as React from "react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {SkeletonBlock} from "../../primitives/skeleton"
import {SimpleTooltip} from "../feedback/simple-tooltip"

/**
 * The name as a field: an outline on hover, and the field's focus ring. It fills the line; beside a
 * `status` it is as wide as its text, so the badge stays at the name.
 */
export type ItemHeroEditable = Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    "value" | "onChange" | "className" | "title"
> & {
    value: string
    onChange: (next: string) => void
    /** Marks the field and shows under the hero; the meta line stays. */
    error?: string
    /** One click that fixes the error ("Use weekly-report"), at the end of its line. */
    errorAction?: {label: string; onSelect: () => void}
    inputRef?: React.Ref<HTMLInputElement>
    /** Beside the name on hover ("Rename"). */
    tooltip?: string
}

export interface ItemHeroProps {
    /** A 40px Mark (`IconTile size={40}` or an entity's own Mark at 40px). */
    mark: React.ReactNode
    title: string
    /** The name is edited in place. `title` stays the read-only fallback. */
    editable?: ItemHeroEditable
    /** The quiet line under the title. */
    meta?: React.ReactNode
    /** After the name: a badge or a state. */
    status?: React.ReactNode
    /** At the end of the line: a switch, Run now, a menu. */
    actions?: React.ReactNode
    className?: string
}

/** The box of the name field, and of the suggested name over it. */
const NAME_BOX = "box-border rounded-sm border border-solid px-1 py-0 text-title"

/** The head of an item view: a 40px Mark, the name or its field, a badge, one line, one action. */
export function ItemHero({mark, title, editable, meta, status, actions, className}: ItemHeroProps) {
    const errorId = React.useId()
    const error = editable?.error
    let name: React.ReactNode
    if (editable) {
        const {
            value,
            onChange,
            error: _error,
            errorAction: _errorAction,
            inputRef,
            tooltip,
            ...input
        } = editable
        name = (
            // Hangs 4px left, so the typed text stays where the read-only name sits.
            <span
                className={cn(
                    "relative flex min-w-0",
                    !meta && LIFT.title,
                    status ? "-mx-1 max-w-[calc(100%+0.25rem)]" : "-ml-1 grow",
                )}
            >
                <SimpleTooltip title={input.disabled ? undefined : tooltip} side="bottom">
                    <input
                        ref={inputRef}
                        {...input}
                        value={value}
                        onChange={(event) => onChange(event.target.value)}
                        aria-invalid={error ? true : input["aria-invalid"]}
                        aria-describedby={error ? errorId : input["aria-describedby"]}
                        className={cn(
                            NAME_BOX,
                            "-my-px h-6 min-w-0 max-w-full truncate bg-transparent font-[inherit] font-semibold text-foreground",
                            status ? "[field-sizing:content]" : "w-full",
                            "transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
                            "placeholder:text-transparent focus-ring-field",
                            error ? "border-destructive" : "border-transparent",
                            !error && !input.disabled && "hover:border-border",
                        )}
                    />
                </SimpleTooltip>
                {/* A focused field cuts its own placeholder with no "…"; that one only sets the width. */}
                {value === "" && input.placeholder ? (
                    <span
                        aria-hidden
                        className={cn(
                            NAME_BOX,
                            "pointer-events-none absolute inset-0 flex items-center border-transparent font-semibold text-muted-foreground",
                        )}
                    >
                        <span className="truncate">{input.placeholder}</span>
                    </span>
                ) : null}
            </span>
        )
    } else {
        name = (
            <h2
                title={title}
                className={cn(
                    "m-0 min-w-0 truncate text-title font-semibold text-foreground",
                    !meta && LIFT.title,
                )}
            >
                {title}
            </h2>
        )
    }
    const hero = (
        <div data-slot="item-hero" className={cn("flex min-w-0 items-start gap-3", className)}>
            <span aria-hidden className="flex shrink-0">
                {mark}
            </span>
            {/* As tall as the Mark, so a name with no line under it sits at its middle. */}
            <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
                <div className="flex min-h-5.5 min-w-0 items-center gap-2">
                    {name}
                    {status && meta ? (
                        // Over a second line the name stays, so the badge comes down to its middle.
                        <span className="flex min-w-0 shrink-0 [translate:0_var(--lift-title)]">
                            {status}
                        </span>
                    ) : (
                        status
                    )}
                </div>
                {meta ? (
                    <div className="min-w-0 text-label font-normal leading-5 text-muted-foreground in-data-[part-size=phone]:leading-4.5">
                        {meta}
                    </div>
                ) : null}
            </div>
            {actions ? (
                <span className="flex shrink-0 items-center gap-1.5 self-center">{actions}</span>
            ) : null}
        </div>
    )
    if (!editable) return hero
    return (
        // One root with and without an error, so the field keeps the focus.
        <div className="flex min-w-0 flex-col gap-1">
            {hero}
            {error ? (
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 text-meta">
                    <span id={errorId} className="text-destructive">
                        {error}
                    </span>
                    {editable.errorAction ? (
                        <button
                            type="button"
                            onClick={editable.errorAction.onSelect}
                            className="min-w-0 cursor-pointer truncate rounded-sm border-0 bg-transparent p-0 font-[inherit] text-meta text-foreground underline underline-offset-2 focus-ring"
                        >
                            {editable.errorAction.label}
                        </button>
                    ) : null}
                </div>
            ) : null}
        </div>
    )
}

/** The loading shape of `ItemHero`: the Mark, the name, and the line under it. */
export function ItemHeroSkeleton({
    meta = true,
    actions,
    className,
}: {
    meta?: boolean
    /** Placeholders at the end of the line, as the loaded view draws its actions. */
    actions?: React.ReactNode
    className?: string
}) {
    return (
        <div data-slot="item-hero" className={cn("flex min-w-0 items-start gap-3", className)}>
            <SkeletonBlock shape="mark" className="size-10 shrink-0" />
            <div className="flex min-h-10 min-w-0 flex-1 flex-col justify-center">
                <div className="flex h-5.5 items-center">
                    <SkeletonBlock className="h-3.5 w-32" />
                </div>
                {meta ? (
                    <div className="flex h-5 items-center">
                        <SkeletonBlock className="h-3 w-3/5" />
                    </div>
                ) : null}
            </div>
            {actions}
        </div>
    )
}
