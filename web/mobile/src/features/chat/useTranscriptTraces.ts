import {useMemo} from "react"

import type {TranscriptTraces} from "@agenta/chat/transcript"
import {canViewSpansAtom} from "@agenta/entities/access"
import {traceDataSummaryAtomFamily} from "@agenta/entities/loadable"
import {openTraceDrawerAtom} from "@agenta/observability/traceDrawer"
import {useAtomValue, useSetAtom} from "jotai"

/** The traces of a chat's runs, for a reader whose role sees them. */
export const useTranscriptTraces = (): TranscriptTraces | undefined => {
    const openTrace = useSetAtom(openTraceDrawerAtom)
    const canViewSpans = useAtomValue(canViewSpansAtom)
    return useMemo(
        () =>
            canViewSpans
                ? {open: (traceId) => openTrace({traceId}), read: traceDataSummaryAtomFamily}
                : undefined,
        [canViewSpans, openTrace],
    )
}
