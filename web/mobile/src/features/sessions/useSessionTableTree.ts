import {useMemo} from "react"

import type {SessionRowVm} from "@agenta/sessions/row"
import type {SessionTreeRow} from "@agenta/sessions/tree"
import {useSessionTree} from "@agenta/sessions-ui"
import type {ListTableGroup} from "@agenta/ui/list-table"

interface TreeItem {
    vm: SessionRowVm
    group: string
}

const itemId = (item: TreeItem) => item.vm.id
const itemParent = (item: TreeItem) => item.vm.stream.calling_session?.id
const itemRunning = (item: TreeItem) => Boolean(item.vm.stream.flags?.is_running)
const itemGroup = (item: TreeItem) => item.group
const itemTitle = (item: TreeItem) => item.vm.title

export interface SessionTableTree {
    /** The groups with their rows in tree order; rows under a collapsed row drop out. */
    groups: ListTableGroup<SessionRowVm>[]
    /** A row's place in its tree. Empty while the tree is off. */
    rowOf: ReadonlyMap<string, SessionTreeRow<TreeItem>>
    toggle: (id: string) => void
}

/** The session tree of a sessions table: each group is its own tree. */
export const useSessionTableTree = ({
    groups,
    enabled,
    focusId,
    list = "sessions-table",
}: {
    groups: ListTableGroup<SessionRowVm>[]
    enabled: boolean
    /** The list, for the rows it keeps collapsed across reloads. */
    list?: string
    focusId?: string | null
}): SessionTableTree => {
    const items = useMemo(
        () => groups.flatMap((group) => group.rows.map((vm): TreeItem => ({vm, group: group.key}))),
        [groups],
    )
    const tree = useSessionTree({
        items,
        id: itemId,
        parentId: itemParent,
        running: itemRunning,
        title: itemTitle,
        list,
        groupOf: itemGroup,
        enabled,
        focusId,
    })
    return useMemo(() => {
        if (!enabled) return {groups, rowOf: new Map(), toggle: tree.toggle}
        const rowOf = new Map(tree.rows.map((row) => [row.id, row]))
        const byGroup = new Map<string, SessionRowVm[]>()
        for (const row of tree.rows) {
            const rows = byGroup.get(row.item.group)
            if (rows) rows.push(row.item.vm)
            else byGroup.set(row.item.group, [row.item.vm])
        }
        return {
            groups: groups.map((group) => ({...group, rows: byGroup.get(group.key) ?? []})),
            rowOf,
            toggle: tree.toggle,
        }
    }, [enabled, groups, tree.rows, tree.toggle])
}
