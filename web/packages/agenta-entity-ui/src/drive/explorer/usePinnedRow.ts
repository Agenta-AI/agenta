import {useCallback, useRef} from "react"

import {defaultRangeExtractor, type Range} from "@tanstack/react-virtual"

/** Keeps one row of a virtual list drawn: the one with the focus, which is also its only Tab stop. */
export const usePinnedRow = () => {
    const row = useRef(-1)
    const rangeExtractor = useCallback((range: Range) => {
        const shown = defaultRangeExtractor(range)
        const pinned = row.current
        if (pinned < 0 || pinned >= range.count || shown.includes(pinned)) return shown
        return [...shown, pinned].sort((a, b) => a - b)
    }, [])
    return {row, rangeExtractor}
}
