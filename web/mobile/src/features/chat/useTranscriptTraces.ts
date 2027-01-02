import {useMemo} from "react"

import type {TranscriptTraces} from "@agenta/chat/transcript"
import {canViewSpansAtom} from "@agenta/entities/access"
import {shouldRequestInstanceOperationAtomFamily} from "@agenta/entities/instance"
import {traceDataSummaryAtomFamily} from "@agenta/entities/loadable"
import {traceToolTimesQueryAtomFamily, type ToolCallTimes} from "@agenta/entities/trace"
import {openTraceDrawerAtom} from "@agenta/observability/traceDrawer"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {atomFamily} from "jotai-family"

const NO_TIMES: ToolCallTimes = {}

const toolTimesAtomFamily = atomFamily((traceId: string) =>
    atom((get) => get(traceToolTimesQueryAtomFamily(traceId)).data ?? NO_TIMES),
)

const noTimesAtom = atom(NO_TIMES)
const pendingReadAtom = atom({isPending: true})

/**
 * The traces of a chat's runs. The read gates itself on the reader's role, and waits for it.
 * Undefined on an API that serves no spans: then the chat reads no trace and opens none.
 */
export const useTranscriptTraces = (): TranscriptTraces | undefined => {
    const openTrace = useSetAtom(openTraceDrawerAtom)
    const canViewSpans = useAtomValue(canViewSpansAtom)
    const shouldQuerySpans = useAtomValue(shouldRequestInstanceOperationAtomFamily("query_spans"))
    const shouldFetchTrace = useAtomValue(shouldRequestInstanceOperationAtomFamily("fetch_trace"))
    return useMemo(() => {
        if (shouldQuerySpans === false) return undefined
        return {
            open: canViewSpans && shouldFetchTrace ? (traceId) => openTrace({traceId}) : undefined,
            // Pending until the API's answer is in, so no "no answer" text shows first.
            read: shouldQuerySpans ? traceDataSummaryAtomFamily : () => pendingReadAtom,
            toolTimes: shouldQuerySpans ? toolTimesAtomFamily : () => noTimesAtom,
        }
    }, [canViewSpans, shouldQuerySpans, shouldFetchTrace, openTrace])
}
