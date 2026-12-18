import {useMemo} from "react"

import {atom, useAtomValue, type Atom} from "jotai"

import type {ToolTimes, TranscriptTraces} from "./host"

const NO_TIMES: Atom<ToolTimes> = atom({})

/** The time of each tool call of a turn, over all its traces; nothing is read until `wanted`. */
export const useToolTimes = (
    traceIds: readonly string[],
    traces: TranscriptTraces | undefined,
    wanted: boolean,
): ToolTimes => {
    const key = traceIds.join()
    const read = useMemo(() => {
        if (!wanted || !traces || !key) return NO_TIMES
        const reads = key.split(",").map(traces.toolTimes)
        // A call that waited for the reader is in two traces: the later one ran it.
        return atom((get): ToolTimes => Object.assign({}, ...reads.map((times) => get(times))))
    }, [key, traces, wanted])
    return useAtomValue(read)
}
