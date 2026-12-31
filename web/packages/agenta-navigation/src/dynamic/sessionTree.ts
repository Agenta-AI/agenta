import {useEffect} from "react"

import {
    arrangeSessionTree,
    sessionTreeCollapsedAtomFamily,
    sessionTreeTalks,
    useReportedSessions,
    type SessionTreeRow,
} from "@agenta/sessions/tree"
import {atom, useSetAtom} from "jotai"
import {atomFamily} from "jotai-family"

/** A rail row's place in its heading's session tree: what the row wrapper draws. */
export type SidebarSessionTreeRow = Omit<SessionTreeRow<unknown>, "item">

interface TreeRef {
    sessionId: string
    parentId?: string | null
    name?: string | null
    running: boolean
    groupKey?: string
    tree?: SidebarSessionTreeRow
    nested?: boolean
}

/** The rows whose children the rail hides, per scope, kept across reloads. */
export const sidebarSessionTreeCollapsedAtomFamily = (scopeId: string) =>
    sessionTreeCollapsedAtomFamily(`rail:${scopeId}`)

/** Hides or shows one row's children. */
export const toggleSidebarSessionTreeAtomFamily = atomFamily((scopeId: string) =>
    atom(null, (_get, set, sessionId: string) =>
        set(sidebarSessionTreeCollapsedAtomFamily(scopeId), sessionId),
    ),
)

/** Children that stopped a moment ago, per scope. `useSidebarSessionTreeState` keeps it. */
export const sidebarSessionTreeReportedAtomFamily = atomFamily((_scopeId: string) =>
    atom<ReadonlySet<string>>(new Set<string>()),
)

/** The open session, whose line to its root is drawn darker. `useSidebarSessionTreeState` keeps it. */
export const sidebarSessionTreeFocusAtomFamily = atomFamily((_scopeId: string) =>
    atom<string | null>(null),
)

const sessionKey = (ref: TreeRef) => ref.sessionId
const parentKey = (ref: TreeRef) => ref.parentId
const isRunning = (ref: TreeRef) => ref.running
const groupKey = (ref: TreeRef) => ref.groupKey ?? ""
const title = (ref: TreeRef) => ref.name ?? ""

/**
 * The sessions a heading with a limit shows: its first `limit` sessions in list order, the open
 * one first, and the sessions above them in the same heading, so the limit never cuts a child
 * from its parent. Counting sessions, not trees, a wide tree cannot fill the heading.
 */
const pickLimited = <T extends TreeRef>(
    refs: readonly T[],
    limitOf: (ref: T) => number | undefined,
    focusId: string | null,
): T[] => {
    const byId = new Map(refs.map((ref) => [ref.sessionId, ref]))
    const focus = focusId ? byId.get(focusId) : undefined
    const keep = new Set<string>()
    const counts = new Map<string, number>()
    for (const ref of focus ? [focus, ...refs.filter((ref) => ref !== focus)] : refs) {
        const limit = limitOf(ref)
        const count = counts.get(groupKey(ref)) ?? 0
        if (limit !== undefined && count >= limit) continue
        counts.set(groupKey(ref), count + 1)
        keep.add(ref.sessionId)
    }
    for (const id of [...keep]) {
        const heading = groupKey(byId.get(id)!)
        let parent = byId.get(byId.get(id)!.parentId ?? "")
        while (parent && groupKey(parent) === heading && !keep.has(parent.sessionId)) {
            keep.add(parent.sessionId)
            parent = byId.get(parent.parentId ?? "")
        }
    }
    return refs.filter((ref) => keep.has(ref.sessionId))
}

/**
 * Puts each heading's rows in tree order and gives every row its `tree`. A parent under another
 * heading leaves its child a detached root there. Rows under a collapsed row drop out.
 */
export const withSidebarSessionTree = <T extends TreeRef>(
    refs: readonly T[],
    {
        collapsed,
        reported,
        focusId,
        placed,
        limitOf,
    }: {
        collapsed: ReadonlySet<string>
        reported: ReadonlySet<string>
        focusId: string | null
        placed: ReadonlySet<string>
        /** How many sessions a row's heading shows; undefined for no limit. */
        limitOf?: (ref: T) => number | undefined
    },
): T[] => {
    const shown = limitOf ? pickLimited(refs, limitOf, focusId) : refs
    const talks = sessionTreeTalks(shown, {
        id: sessionKey,
        parentId: parentKey,
        running: isRunning,
        reported,
    })
    const rows = arrangeSessionTree(shown, {
        id: sessionKey,
        parentId: parentKey,
        groupOf: groupKey,
        placed,
        collapsed,
        focusId,
        talks,
        title,
    })
    const out: T[] = []
    for (const {item, ...tree} of rows)
        out.push({...item, tree, nested: tree.depth > 0 && !tree.detached})
    return out
}

/**
 * Keeps one scope's tree state that lives outside the rows: the children that just stopped, and
 * the open session. Mount it once where the rail renders.
 */
export const useSidebarSessionTreeState = (
    scopeId: string,
    {
        runningIds,
        enabled,
        focusId,
    }: {
        /** Every running session of the scope, also those under a collapsed row. */
        runningIds: readonly string[]
        enabled: boolean
        focusId: string | null
    },
) => {
    const reported = useReportedSessions(runningIds, enabled)
    const setReported = useSetAtom(sidebarSessionTreeReportedAtomFamily(scopeId))
    useEffect(() => setReported(reported), [reported, setReported])
    const setFocus = useSetAtom(sidebarSessionTreeFocusAtomFamily(scopeId))
    useEffect(() => setFocus(enabled ? focusId : null), [enabled, focusId, setFocus])
}
