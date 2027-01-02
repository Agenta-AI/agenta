import {useEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {DotsIcon} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {WarningCircle} from "@phosphor-icons/react"
import type {ToolUIPart} from "ai"
import {flushSync} from "react-dom"

import type {ActivityStep} from "../../model"
import type {ToolTimes} from "../host"

import {ClientStep} from "./ClientStep"
import {StepPayload} from "./StepPayload"
import {ThoughtStep} from "./ThoughtStep"
import {StepDot, TimelineStep} from "./TimelineStep"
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

/** What the calls of one step took together; undefined while one of them has no time. */
const timeOf = (calls: readonly ToolUIPart[], times: ToolTimes | undefined): number | undefined => {
    const known = calls.flatMap(({toolCallId}) => times?.[toolCallId] ?? [])
    return known.length === calls.length ? known.reduce((sum, ms) => sum + ms, 0) : undefined
}

const StepBody = ({
    step,
    times,
    debug,
    live,
    last,
    renderClientTool,
}: {
    step: ActivityStep
    debug: boolean
    times?: ToolTimes
    live: boolean
    last: boolean
    renderClientTool?: (part: ToolUIPart) => ReactNode
}) => {
    switch (step.kind) {
        case "thought":
            return (
                <ThoughtStep texts={step.texts} streaming={step.streaming && live} urgent={!last} />
            )
        case "client":
            return <ClientStep part={step.part} debug={debug} render={renderClientTool} />
        case "tool":
            return (
                <ToolStep
                    part={step.part}
                    later={step.later}
                    files={step.files}
                    durationMs={step.durationMs ?? timeOf([step.part, ...step.later], times)}
                    times={step.later.length ? times : undefined}
                    debug={debug}
                    live={live}
                />
            )
        default: {
            const unreachable: never = step
            return unreachable
        }
    }
}

export interface TimelineProps {
    steps: readonly ActivityStep[]
    /** The time of each call, from the run's traces. */
    times?: ToolTimes
    /** Debug mode: a step opens to its data as JSON. */
    debug?: boolean
    /** The run goes on: a new step arrives with its motion. */
    live: boolean
    open: boolean
    /** The run line has a mark, so the line starts under it. */
    fromHeader: boolean
    /** The server's own words for a failed run, as the last step. */
    failureDetail?: string | null
    renderClientTool?: (part: ToolUIPart) => ReactNode
}

/** The run's steps on one unbroken line. */
export const Timeline = ({
    steps,
    times,
    debug = false,
    live,
    open,
    fromHeader,
    failureDetail,
    renderClientTool,
}: TimelineProps) => {
    const t = useT(chatTranscriptCatalog, chatActivityCatalog)
    // What the run showed stays whole while the timeline closes; the next opening folds it.
    const [all, setAll] = useState(live)
    const [wasOpen, setWasOpen] = useState(open)
    if (live && !all) setAll(true)
    if (open !== wasOpen) {
        setWasOpen(open)
        if (open && !live) setAll(false)
    }
    const listRef = useRef<HTMLOListElement>(null)
    // Only a step that lands on a timeline already on screen arrives; history is just there.
    const mounted = useRef(false)
    useEffect(() => {
        mounted.current = true
    }, [])
    const arrives = live && mounted.current

    const folded = !live && !all && steps.length > MAX_SETTLED_STEPS
    const hidden = folded ? steps.length - 2 : 0
    const visible = folded ? [steps[0], steps[steps.length - 1]] : steps
    // One line from the first dot (or the run line's mark) to the last.
    const lastDot = failureDetail ? visible.length : visible.length - 1

    const items = visible.map((step, at) => (
        <StepItem
            key={step.key}
            arrives={arrives}
            fromHeader={fromHeader && at === 0}
            onLine={at < lastDot}
        >
            <StepBody
                step={step}
                times={times}
                debug={debug}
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
                <StepDot />
                <button
                    type="button"
                    aria-expanded={false}
                    onClick={() => {
                        flushSync(() => setAll(true))
                        // The row goes away under the focus: the first step it showed takes it.
                        const list = listRef.current
                        const first = list?.querySelector<HTMLElement>("li:nth-child(n+2) button")
                        ;(first ?? list)?.focus({preventScroll: true})
                    }}
                    className="focus-ring-inset -ml-1.5 flex h-6 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-1.5 text-label text-muted-foreground transition-colors hover:text-foreground"
                >
                    <DotsIcon aria-hidden className="size-4 in-data-[phone-scale]:size-4.5" />
                    <span className={LIFT.label}>
                        {t("chat.transcript.moreSteps", {count: hidden})}
                    </span>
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
                    <TimelineStep icon={<WarningCircle />} words={t("chat.transcript.failed")} />
                    <div className="ml-6 pt-1">
                        <StepPayload label={t("chat.activity.labelNote")} value={failureDetail} />
                    </div>
                </StepItem>
            ) : null}
        </ol>
    )
}
