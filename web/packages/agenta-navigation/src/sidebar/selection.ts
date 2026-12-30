import type {SidebarPage, SidebarSection, SidebarSelection} from "./model"

/** `/foo` matches `/foo/bar` and `/foo?x`, not `/foobar`; `/foo/` matches descendants only. */
const matchesPath = (path: string, link: string) => {
    if (link.endsWith("/")) return path.startsWith(link)
    return path.startsWith(link) && ["", "/", "?", "#"].includes(path.charAt(link.length))
}

const withChildren = (pages: readonly SidebarPage[]): SidebarPage[] =>
    pages.flatMap((page) => [page, ...withChildren(page.children ?? [])])

/** Every row that can be the open one, also in "More" and under closed headings. */
const rowsOf = (section: SidebarSection): Pick<SidebarPage, "key" | "link" | "matchLinks">[] => {
    if (section.kind === "pages")
        return withChildren([...section.items, ...(section.arrange?.hidden ?? [])]).filter(
            (page) => !page.button,
        )
    return section.state.kind === "ready" ? section.state.groups.flatMap((group) => group.rows) : []
}

/** The open row: the scope's own answer when that row exists, else the longest matching link. */
export const selectedRowKey = (
    sections: readonly SidebarSection[],
    selection: SidebarSelection,
    path: string,
): string | undefined => {
    if (selection.mode === "controlled") return selection.selectedKey
    const rows = sections.flatMap(rowsOf)
    const pinnedKey = selection.pinnedKey
    // A session the list does not hold selects nothing: the route match would name another page.
    if (pinnedKey) return rows.some((row) => row.key === pinnedKey) ? pinnedKey : undefined
    let best: {key: string; length: number} | undefined
    for (const row of rows) {
        for (const link of row.matchLinks ?? (row.link ? [row.link] : [])) {
            if (matchesPath(path, link) && (!best || link.length > best.length))
                best = {key: row.key, length: link.length}
        }
    }
    return best?.key
}
