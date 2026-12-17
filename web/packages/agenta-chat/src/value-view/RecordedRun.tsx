import {useId} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import valueViewCatalog from "@agenta/i18n/catalogs/chat.valueView"
import {HeightCollapse} from "@agenta/ui/layout"
import {useAtomValue, useSetAtom} from "jotai"

import {formatElapsed} from "../hooks/useTurnClock"
import type {ActivityStep} from "../model/activitySteps"
import {activityFoldKey, expandedValueAtomFamily, setExpandedAtom} from "../state/expandState"
import {RunLineRow} from "../transcript/RunLineRow"
import {Timeline} from "../transcript/timeline"

/** A finished run read back from a trace: its time, its calls, and its steps under them. */
export const RecordedRun = ({
    runKey,
    steps,
    durationMs,
    label,
}: {
    runKey: string
    steps: readonly ActivityStep[]
    durationMs?: number
    /** "Turn 2", when the chat has more than one. */
    label?: string
}) => {
    const t = useT(valueViewCatalog)
    const tActivity = useT(chatActivityCatalog)
    const foldKey = activityFoldKey(runKey)
    const open = useAtomValue(expandedValueAtomFamily(foldKey)) ?? false
    const setExpanded = useSetAtom(setExpandedAtom)
    const regionId = useId()
    // Server and client tools both count; a thought is not a call.
    const calls = steps.filter((step) => step.kind !== "thought").length
    if (!steps.length && durationMs === undefined) return null
    return (
        <div className="min-w-0">
            <RunLineRow
                open={open}
                controls={regionId}
                onToggle={
                    steps.length ? () => setExpanded({key: foldKey, value: !open}) : undefined
                }
            >
                {label ? <span className="shrink-0">{label}</span> : null}
                <span className="min-w-0 truncate">
                    {durationMs === undefined
                        ? tActivity("chat.activity.worked")
                        : tActivity("chat.activity.workedFor", {
                              time: formatElapsed(durationMs, {live: false}),
                          })}
                </span>
                {calls ? (
                    <span className="shrink-0">
                        · {t("chat.valueView.toolCalls", {count: calls})}
                    </span>
                ) : null}
            </RunLineRow>
            {steps.length ? (
                <div id={regionId}>
                    <HeightCollapse open={open}>
                        <div className="pb-2.5 pt-3">
                            <Timeline steps={steps} live={false} open fromHeader={false} />
                        </div>
                    </HeightCollapse>
                </div>
            ) : null}
        </div>
    )
}
