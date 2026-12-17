import {useMemo} from "react"

import type {TranscriptTraces} from "@agenta/chat/transcript"
import {canViewSpansAtom} from "@agenta/entities/access"
import {traceDataSummaryAtomFamily} from "@agenta/entities/loadable"
import {openTraceDrawerAtom} from "@agenta/observability/traceDrawer"
import {useAtomValue, useSetAtom} from "jotai"

/** The traces of a chat's runs. The read gates itself on the reader's role, and waits for it. */
export const useTranscriptTraces = (): TranscriptTraces => {
    const openTrace = useSetAtom(openTraceDrawerAtom)
    const canViewSpans = useAtomValue(canViewSpansAtom)
    return useMemo(
        () => ({
            open: canViewSpans ? (traceId) => openTrace({traceId}) : undefined,
            read: traceDataSummaryAtomFamily,
        }),
        [canViewSpans, openTrace],
    )
}
