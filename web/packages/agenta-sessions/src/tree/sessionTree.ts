/**
 * The session tree: sessions that an agent in another session started sit under that session.
 * One model for every list (rail, menu, table): it orders the rows, gives each row the guide
 * pieces to draw, the lineage of the focused session, and the pulses of a parent and a child
 * that talk. It is pure: the lists render it.
 */

/** A guide column's shape in one row. */
export type SessionTreeGuide = "none" | "pipe" | "tee" | "elbow"

/** How a guide piece is drawn: the plain line, or the darker lineage of the focused row. */
export type SessionTreeTone = "base" | "lineage"

/** One step of a pulse along a line: this piece lights at `index` of `count` steps. */
export interface SessionTreePulse {
    /** The talking child's id: every piece of one line shares it, and with it the timing. */
    edge: string
    index: number
    count: number
}

/** One drawn piece of a guide column. Absent when the column has no such piece. */
export interface SessionTreePiece {
    tone: SessionTreeTone
    pulses: SessionTreePulse[]
}

/** A guide column: `top` is above the row's middle, `bottom` below it, `bend` turns into the row. */
export interface SessionTreeColumn {
    guide: SessionTreeGuide
    top: SessionTreePiece | null
    bottom: SessionTreePiece | null
    bend: SessionTreePiece | null
}

export interface SessionTreeRow<T> {
    item: T
    id: string
    /** Columns left of the row: one per level. A root, detached or not, has none. */
    depth: number
    /** A root whose session was started by another session: flush, never under the row above. */
    detached: boolean
    /**
     * The title of the session that started this one, when that session is in the list but this
     * row is not drawn under it: under another heading, in a cycle, or deeper than `maxDepth`.
     * Null for a row under its parent, and for a parent that is not in the list.
     */
    startedBy: string | null
    /** Collapsed, and a session hidden under it talks with its parent: the toggle shows it. */
    talkHidden: boolean
    /** The direct children in this list. */
    childCount: number
    /** Every descendant in this list, also under a collapsed row. */
    descendantCount: number
    collapsed: boolean
    columns: SessionTreeColumn[]
    /** The line from under this row's icon down to its children. Null with no children shown. */
    drop: SessionTreePiece | null
}

/** A message on the line between a parent and its child. `down`: parent to child. */
export interface SessionTreeTalk {
    parentId: string
    childId: string
    direction: "down" | "up"
}

export interface SessionTreeOptions<T> {
    id: (item: T) => string
    /** The session that started this one, or null for a session a person started. */
    parentId: (item: T) => string | null | undefined
    /**
     * The heading a row sits under. A tree never crosses headings: a parent under another
     * heading leaves its child a detached root. Headings keep their first-seen order.
     */
    groupOf?: (item: T) => string
    /** Rows a person put in place by hand: their tree sits at their own place, not its newest. */
    placed?: ReadonlySet<string>
    /**
     * Rows whose children are hidden. A collapsed row above `focusId` still shows the branch
     * down to it, so the open session never drops out of the list.
     */
    collapsed?: ReadonlySet<string>
    /** The open (or hovered) session: its line up to its root is drawn as lineage. */
    focusId?: string | null
    talks?: readonly SessionTreeTalk[]
    /** The deepest indent. Deeper rows sit at this depth, with `startedBy` naming their parent. */
    maxDepth?: number
    /** A session's title, for `startedBy`. */
    title?: (item: T) => string
}

/** The deepest indent a list draws: past it, a title would have no room left. */
export const SESSION_TREE_MAX_DEPTH = 3

interface Node<T> {
    item: T
    id: string
    parentId: string | null
    /** The parent id the item names, also when that parent is not in the list. */
    namedParentId: string | null
    /** The first-seen index of the row's heading. */
    group: number
    kids: Node<T>[]
    /** Smallest input index in the subtree: where the whole tree sits in the list. */
    rank: number
}

/**
 * Arranges `items` into tree order. The input order is the list's order (newest activity first,
 * or a hand-made order): a tree takes the place of its highest member, and children keep the
 * input order among themselves. A parent missing from the list makes its child a detached root.
 * A cycle (bad data) makes its members detached roots.
 */
export const arrangeSessionTree = <T>(
    items: readonly T[],
    {
        id,
        parentId,
        groupOf,
        placed,
        collapsed,
        focusId,
        talks,
        maxDepth = SESSION_TREE_MAX_DEPTH,
        title,
    }: SessionTreeOptions<T>,
): SessionTreeRow<T>[] => {
    const byId = new Map<string, Node<T>>()
    const groups = new Map<string, number>()
    items.forEach((item, index) => {
        const key = id(item)
        if (byId.has(key)) return
        const named = parentId(item) ?? null
        const groupKey = groupOf?.(item) ?? ""
        if (!groups.has(groupKey)) groups.set(groupKey, groups.size)
        const group = groups.get(groupKey)!
        byId.set(key, {
            item,
            id: key,
            parentId: null,
            namedParentId: named,
            group,
            kids: [],
            rank: index,
        })
    })

    const roots: Node<T>[] = []
    for (const node of byId.values()) {
        const parent = node.namedParentId ? byId.get(node.namedParentId) : undefined
        if (
            parent &&
            parent !== node &&
            parent.group === node.group &&
            !isAncestor(node, parent, byId)
        ) {
            node.parentId = parent.id
            parent.kids.push(node)
        } else {
            roots.push(node)
        }
    }

    const rankOf = (node: Node<T>): number => {
        const own = node.rank
        for (const kid of node.kids) node.rank = Math.min(node.rank, rankOf(kid))
        if (placed?.has(node.id)) node.rank = own
        return node.rank
    }
    roots.forEach(rankOf)
    roots.sort((a, b) => a.group - b.group || a.rank - b.rank)

    const countOf = (node: Node<T>): number =>
        node.kids.reduce((sum, kid) => sum + 1 + countOf(kid), 0)

    const titleOf = (key: string | null) => {
        const node = key ? byId.get(key) : undefined
        return node ? (title?.(node.item) ?? node.id) : null
    }

    // The open session and the rows above it: a collapsed row on this path shows only this
    // branch, so the open session stays in the list.
    const focusPath = new Set<string>()
    for (let node = focusId ? byId.get(focusId) : undefined; node; ) {
        focusPath.add(node.id)
        node = node.parentId ? byId.get(node.parentId) : undefined
    }
    // `pathOnly`: below a collapsed row, so only the branch down to the open session shows.
    const shownKids = (node: Node<T>, pathOnly: boolean) =>
        pathOnly || collapsed?.has(node.id)
            ? node.kids.filter((kid) => focusPath.has(kid.id))
            : node.kids

    // `apart`: deeper than `maxDepth`, so drawn at that depth with no bend, its parent named.
    interface Flat {
        node: Node<T>
        depth: number
        lasts: boolean[]
        detached: boolean
        apart: boolean
        kids: Node<T>[]
    }
    const flat: Flat[] = []
    const walk = (
        node: Node<T>,
        depth: number,
        lasts: boolean[],
        detached: boolean,
        apart: boolean,
        pathOnly: boolean,
    ) => {
        const kids = shownKids(node, pathOnly)
        const kidsPathOnly = pathOnly || Boolean(collapsed?.has(node.id))
        flat.push({node, depth, lasts, detached, apart, kids})
        kids.forEach((kid, index) =>
            depth >= maxDepth
                ? walk(kid, depth, lasts, false, true, kidsPathOnly)
                : walk(
                      kid,
                      depth + 1,
                      [...lasts, index === kids.length - 1],
                      false,
                      false,
                      kidsPathOnly,
                  ),
        )
    }
    for (const root of roots) {
        const detached = Boolean(root.namedParentId)
        // Flush, like any root: an indent would read as a child of the row above.
        walk(root, 0, [], detached, false, false)
    }

    const apartIds = new Set(flat.filter((entry) => entry.apart).map((entry) => entry.node.id))
    const rows: SessionTreeRow<T>[] = flat.map(({node, depth, lasts, detached, apart, kids}) => ({
        item: node.item,
        id: node.id,
        depth,
        detached,
        // A session that names itself gets the plain mark, not its own title.
        startedBy:
            (detached || apart) && node.namedParentId !== node.id
                ? titleOf(node.namedParentId)
                : null,
        talkHidden: false,
        childCount: node.kids.length,
        descendantCount: countOf(node),
        collapsed: Boolean(collapsed?.has(node.id)) && node.kids.length > 0,
        columns: lasts.map((last, column) => columnFor(!apart && column === depth - 1, last)),
        drop: kids.length > 0 && depth < maxDepth ? piece() : null,
    }))

    const indexOf = new Map(rows.map((row, index) => [row.id, index]))
    interface Step {
        row: number
        column: number
        part: Part | "drop"
    }
    const pieceRun = (childId: string): Step[] | null => {
        const child = byId.get(childId)
        const childIndex = indexOf.get(childId)
        if (!child?.parentId || childIndex === undefined || apartIds.has(childId)) return null
        const parentIndex = indexOf.get(child.parentId)
        if (parentIndex === undefined) return null
        const column = rows[childIndex].depth - 1
        const run: Step[] = [{row: parentIndex, column, part: "drop"}]
        for (let row = parentIndex + 1; row < childIndex; row++)
            run.push({row, column, part: "top"}, {row, column, part: "bottom"})
        run.push({row: childIndex, column, part: "top"}, {row: childIndex, column, part: "bend"})
        return run
    }

    // Lineage: every line from the focused row up to its root.
    let focus = focusId ? byId.get(focusId) : undefined
    while (focus?.parentId) {
        for (const step of pieceRun(focus.id) ?? []) {
            const piece = pieceAt(rows, step)
            if (piece) piece.tone = "lineage"
        }
        focus = byId.get(focus.parentId)
    }

    for (const talk of talks ?? []) {
        const child = byId.get(talk.childId)
        if (child?.parentId !== talk.parentId) continue
        if (!indexOf.has(talk.childId)) {
            // Hidden under a collapsed row: that row carries the talk. Rows on the open session's
            // branch show under it, so skip shown rows that are not collapsed.
            let above = byId.get(talk.parentId)
            while (above && !(indexOf.has(above.id) && collapsed?.has(above.id)))
                above = above.parentId ? byId.get(above.parentId) : undefined
            if (above) rows[indexOf.get(above.id)!].talkHidden = true
            continue
        }
        const run = pieceRun(talk.childId)
        if (!run) continue
        const ordered = talk.direction === "down" ? run : [...run].reverse()
        ordered.forEach((step, index) => {
            pieceAt(rows, step)?.pulses.push({
                edge: `${talk.childId}:${talk.direction}`,
                index,
                count: ordered.length,
            })
        })
    }
    return rows
}

type Part = "top" | "bottom" | "bend"

const pieceAt = <T>(
    rows: SessionTreeRow<T>[],
    {row, column, part}: {row: number; column: number; part: Part | "drop"},
): SessionTreePiece | null =>
    part === "drop" ? rows[row].drop : (rows[row].columns[column]?.[part] ?? null)

const piece = (): SessionTreePiece => ({tone: "base", pulses: []})

const columnFor = (own: boolean, last: boolean): SessionTreeColumn => {
    if (own) {
        const guide: SessionTreeGuide = last ? "elbow" : "tee"
        return {guide, top: piece(), bottom: guide === "tee" ? piece() : null, bend: piece()}
    }
    return last
        ? {guide: "none", top: null, bottom: null, bend: null}
        : {guide: "pipe", top: piece(), bottom: piece(), bend: null}
}

const isAncestor = <T>(node: Node<T>, candidate: Node<T>, byId: Map<string, Node<T>>) => {
    // Only a loop back to `node` counts; `seen` stops a loop above it.
    const seen = new Set<string>()
    let current: Node<T> | undefined = candidate
    while (current?.namedParentId && !seen.has(current.id)) {
        if (current.namedParentId === node.id) return true
        seen.add(current.id)
        current = byId.get(current.namedParentId)
    }
    return false
}

/**
 * The talks of a list. A running child works on what its parent asked: a pulse runs down to it.
 * A child in `reported` stopped a moment ago, so its result reaches the parent: a pulse runs up.
 * Only a child whose parent is in the list counts.
 */
export const sessionTreeTalks = <T>(
    items: readonly T[],
    {
        id,
        parentId,
        running,
        reported,
    }: {
        id: (item: T) => string
        parentId: (item: T) => string | null | undefined
        running: (item: T) => boolean
        /** Children that stopped running a moment ago. */
        reported: ReadonlySet<string>
    },
): SessionTreeTalk[] => {
    const present = new Set(items.map(id))
    const talks: SessionTreeTalk[] = []
    for (const item of items) {
        const parent = parentId(item)
        if (!parent || !present.has(parent)) continue
        const childId = id(item)
        if (running(item)) talks.push({parentId: parent, childId, direction: "down"})
        else if (reported.has(childId)) talks.push({parentId: parent, childId, direction: "up"})
    }
    return talks
}
