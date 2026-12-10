import {useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent} from "react"

import {
    filterSections,
    flattenSections,
    type PaletteItem,
    type PaletteSection,
} from "@agenta/editor/palette"

/** A list opened from a button: filter, highlight and keys; `typeToFilter` filters with no search box. */
export function useListMenu({
    sections,
    open,
    onPick,
    typeToFilter = false,
}: {
    sections: PaletteSection[]
    open: boolean
    onPick: (item: PaletteItem) => void
    typeToFilter?: boolean
}) {
    const [query, setQuery] = useState("")
    const visible = useMemo(() => filterSections(sections, query), [sections, query])
    const items = useMemo(() => flattenSections(visible), [visible])
    const [activeIndex, setActiveIndex] = useState(0)
    // Read on opening only: a list that changes under an open menu keeps its highlight.
    const sectionsRef = useRef(sections)
    sectionsRef.current = sections

    useEffect(() => {
        if (!open) return
        setQuery("")
        const current = flattenSections(sectionsRef.current).findIndex((item) => item.current)
        setActiveIndex(Math.max(0, current))
    }, [open])

    useEffect(() => {
        if (query) setActiveIndex(0)
    }, [query])

    // Back to the chosen row (the model menu, when the pointer leaves); a list with none keeps its row.
    const returnToCurrent = useCallback(() => {
        const current = items.findIndex((item) => item.current)
        if (current >= 0) setActiveIndex(current)
    }, [items])

    const listId = useId()
    const optionId = useCallback((index: number) => `${listId}-opt-${index}`, [listId])

    const onKeyDown = useCallback(
        (event: KeyboardEvent<HTMLElement>) => {
            if (typeToFilter && !event.ctrlKey && !event.metaKey && !event.altKey) {
                if (event.key.length === 1 && !(event.key === " " && !query)) {
                    event.preventDefault()
                    setQuery((current) => current + event.key)
                    return
                }
                if (event.key === "Backspace" && query) {
                    event.preventDefault()
                    setQuery((current) => current.slice(0, -1))
                    return
                }
            }
            if (!items.length) return
            const last = items.length - 1
            const move: Record<string, (i: number) => number> = {
                ArrowDown: (i) => (i >= last ? 0 : i + 1),
                ArrowUp: (i) => (i <= 0 ? last : i - 1),
                Home: () => 0,
                End: () => last,
            }
            if (move[event.key]) {
                event.preventDefault()
                setActiveIndex(move[event.key])
                return
            }
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault()
                const item = items[activeIndex]
                if (item) onPick(item)
            }
        },
        [activeIndex, items, onPick, query, typeToFilter],
    )

    return {
        query,
        setQuery,
        visible,
        activeIndex,
        setActiveIndex,
        returnToCurrent,
        onKeyDown,
        listId,
        optionId,
    }
}
