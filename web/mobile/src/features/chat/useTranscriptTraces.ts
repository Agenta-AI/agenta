import {useMemo} from "react"

import type {TranscriptTraces} from "@agenta/chat/transcript"
import {canViewSpansAtom} from "@agenta/entities/access"
import {traceDataSummaryAtomFamily} from "@agenta/entities/loadable"
import {traceToolTimesQueryAtomFamily, type ToolCallTimes} from "@agenta/entities/trace"
import {openTraceDrawerAtom} from "@agenta/observability/traceDrawer"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {atomFamily} from "jotai-family"

const NO_TIMES: ToolCallTimes = {}

const toolTimesAtomFamily = atomFamily((traceId: string) =>
    atom((get) => get(traceToolTimesQueryAtomFamily(traceId)).data ?? NO_TIMES),
)

/** The traces of a chat's runs. The read gates itself on the reader's role, and waits for it. */
export const useTranscriptTraces = (): TranscriptTraces => {
    const openTrace = useSetAtom(openTraceDrawerAtom)
    const canViewSpans = useAtomValue(canViewSpansAtom)
    return useMemo(
        () => ({
            open: canViewSpans ? (traceId) => openTrace({traceId}) : undefined,
            read: traceDataSummaryAtomFamily,
            toolTimes: toolTimesAtomFamily,
        }),
        [canViewSpans, openTrace],
    )
}
