import {useMemo} from "react"

import {
    arrangeSessionTree,
    sessionTreeCollapsedAtomFamily,
    sessionTreeTalks,
    useReportedSessions,
    type SessionTreeRow,
} from "@agenta/sessions/tree"
import {useAtom} from "jotai"

export interface UseSessionTreeArgs<T> {
    items: readonly T[]
    id: (item: T) => string
    /** The session that started this one (`calling_session.id`). */
    parentId: (item: T) => string | null | undefined
    running: (item: T) => boolean
    /** A session's title: a row away from its parent names it. */
    title: (item: T) => string
    /** The list, for the rows it keeps collapsed across reloads. */
    list: string
    /** The heading a row sits under; a tree never crosses headings. */
    groupOf?: (item: T) => string
    /** Off: a flat list, every row a root, no guides and no pulses. */
    enabled: boolean
    /** The open (or hovered) session, whose line to its root is drawn darker. */
    focusId?: string | null
}

export interface SessionTree<T> {
    rows: SessionTreeRow<T>[]
    /** Hides or shows a row's children. */
    toggle: (id: string) => void
}

/**
 * THE session tree of one list: its rows in tree order with their guides, the collapsed rows,
 * and the talks. A running child gets a pulse down from its parent; a child that stops gets one
 * pulse up for a moment, as its result reaches the parent.
 */
export const useSessionTree = <T>({
    items,
    id,
    parentId,
    running,
    title,
    list,
    groupOf,
    enabled,
    focusId,
}: UseSessionTreeArgs<T>): SessionTree<T> => {
    const [collapsed, toggle] = useAtom(sessionTreeCollapsedAtomFamily(list))

    const runningIds = useMemo(() => items.filter(running).map(id), [id, items, running])
    const reported = useReportedSessions(runningIds, enabled)

    const rows = useMemo(() => {
        const talks = enabled ? sessionTreeTalks(items, {id, parentId, running, reported}) : []
        return arrangeSessionTree(items, {
            id,
            parentId: enabled ? parentId : () => null,
            groupOf,
            collapsed,
            focusId: enabled ? focusId : null,
            talks,
            title,
        })
    }, [collapsed, enabled, focusId, groupOf, id, items, parentId, reported, running, title])

    return {rows, toggle}
}
