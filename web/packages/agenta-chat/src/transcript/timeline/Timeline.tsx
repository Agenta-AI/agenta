import {useEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {DotsIcon} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {WarningCircle} from "@phosphor-icons/react"
import type {ToolUIPart} from "ai"

import type {ActivityStep} from "../../model"

import {ClientStep} from "./ClientStep"
import {StepPayload} from "./StepPayload"
import {ThoughtStep} from "./ThoughtStep"
import {TimelineStep} from "./TimelineStep"
import {ToolStep} from "./ToolStep"

/** A finished run with more steps than this shows its first and last, and a row for the rest. */
const MAX_SETTLED_STEPS = 8

/** One place on the line. It keeps its entrance for life, so a later render never replays it. */
const StepItem = ({
    arrives,
    fromHeader = false,
    onLine,
    children,
}: {
    arrives: boolean
    /** The line goes on from here to the next dot. */
    onLine: boolean
    /** The line comes down from the run line's mark. */
    fromHeader?: boolean
    children: ReactNode
}) => {
    const [arrived] = useState(arrives)
    return (
        <li
            data-line={onLine || undefined}
            className={cn("ag-tl-step min-w-0", arrived && "ag-tl-arrive")}
        >
            {fromHeader ? <span aria-hidden className="ag-tl-from-header" /> : null}
            {children}
        </li>
    )
}

const StepBody = ({
    step,
    live,
    last,
    renderClientTool,
}: {
    step: ActivityStep
    live: boolean
    last: boolean
    renderClientTool?: (part: ToolUIPart) => ReactNode
}) => {
    switch (step.kind) {
        case "thought":
            return (
                <ThoughtStep text={step.text} streaming={step.streaming && live} urgent={!last} />
            )
        case "client":
            return <ClientStep part={step.part} render={renderClientTool} />
        case "tool":
            return (
                <ToolStep
                    part={step.part}
                    files={step.files}
                    durationMs={step.durationMs}
                    live={live}
                />
            )
        default: {
            const unreachable: never = step
            return unreachable
        }
    }
}

/** Finished prose sits beside the line; everything else is a step on it. */
const hasDot = (step: ActivityStep, live: boolean): boolean =>
    step.kind !== "thought" || (step.streaming && live)

export interface TimelineProps {
    steps: readonly ActivityStep[]
    /** The run goes on: a new step arrives with its motion. */
    live: boolean
    /** The run line has a mark, so the line starts under it. */
    fromHeader: boolean
    /** The server's own words for a failed run, as the last step. */
    failureDetail?: string | null
    renderClientTool?: (part: ToolUIPart) => ReactNode
}

/** The run's steps on one unbroken line. */
export const Timeline = ({
    steps,
    live,
    fromHeader,
    failureDetail,
    renderClientTool,
}: TimelineProps) => {
    const t = useT(chatTranscriptCatalog, chatActivityCatalog)
    const [all, setAll] = useState(false)
    const listRef = useRef<HTMLOListElement>(null)
    // Only a step that lands on a timeline already on screen arrives; history is just there.
    const mounted = useRef(false)
    useEffect(() => {
        mounted.current = true
    }, [])
    const arrives = live && mounted.current

    const folded = !live && !all && steps.length > MAX_SETTLED_STEPS
    const hidden = folded ? steps.length - 2 : 0
    const dotted = steps.filter((step) => hasDot(step, live))
    const ends = dotted.length > 1 ? dotted : steps
    const visible = folded ? [ends[0], ends[ends.length - 1]] : steps
    // One line from the first dot (or the run line's mark) to the last; a thought has no dot.
    const firstDot = fromHeader ? 0 : visible.findIndex((step) => hasDot(step, live))
    const lastDot = failureDetail
        ? visible.length
        : visible.findLastIndex((step) => hasDot(step, live))

    const items = visible.map((step, at) => (
        <StepItem
            key={step.key}
            arrives={arrives}
            fromHeader={fromHeader && at === 0}
            onLine={firstDot >= 0 && at >= firstDot && at < lastDot}
        >
            <StepBody
                step={step}
                live={live}
                last={step === steps.at(-1)}
                renderClientTool={renderClientTool}
            />
        </StepItem>
    ))
    if (hidden)
        items.splice(
            1,
            0,
            <StepItem key="more" arrives={false} onLine>
                <span aria-hidden className="ag-tl-dot" />
                <button
                    type="button"
                    onClick={() => {
                        setAll(true)
                        // The row goes away under the focus: the list takes it, so Tab goes on there.
                        listRef.current?.focus({preventScroll: true})
                    }}
                    className="focus-ring-inset -ml-1.5 flex h-6 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-1.5 text-label text-muted-foreground transition-colors hover:text-foreground"
                >
                    <DotsIcon aria-hidden className="size-4" />
                    {t("chat.transcript.moreSteps", {count: hidden})}
                </button>
            </StepItem>,
        )

    return (
        <ol
            ref={listRef}
            tabIndex={-1}
            className="m-0 outline-none flex min-w-0 list-none flex-col gap-3 p-0"
        >
            {items}
            {failureDetail ? (
                <StepItem arrives={false} fromHeader={fromHeader && !items.length} onLine={false}>
                    <TimelineStep
                        icon={<WarningCircle />}
                        words={t("chat.transcript.runStopped")}
                    />
                    <div className="ml-6 pt-1">
                        <StepPayload label={t("chat.activity.labelNote")} value={failureDetail} />
                    </div>
                </StepItem>
            ) : null}
        </ol>
    )
}
