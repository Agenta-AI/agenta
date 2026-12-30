import type {PaneCrumb} from "../pane"

import type {ViewTitle} from "./context"
import type {ViewInnerStep, ViewSectionCrumb} from "./types"
import type {EntryMap, ViewEntry} from "./useViewStackNav"

/** The path of the open views: "Agent / Integrations / Zendesk", and the step inside the last one. */
export const viewCrumbs = ({
    rootTitle,
    section,
    entries,
    titles,
    step,
    onRoot,
    onView,
    onStepBack,
}: {
    rootTitle: string | undefined
    section: ViewSectionCrumb | null
    entries: readonly Pick<ViewEntry, "key" | "view">[]
    titles: EntryMap<ViewTitle | null>
    step: ViewInnerStep | undefined
    onRoot: () => void
    /** Go back to the first `count` views. */
    onView: (count: number) => void
    onStepBack: () => void
}): PaneCrumb[] => {
    const crumbs: PaneCrumb[] = []
    if (rootTitle !== undefined)
        crumbs.push({key: "root", title: {kind: "text", text: rootTitle}, onSelect: onRoot})
    if (section)
        crumbs.push({
            key: "section",
            title: {kind: "text", text: section.title},
            onSelect: section.onSelect,
        })
    entries.forEach((entry, index) => {
        if (entries[index + 1]?.view.coversOpener) return
        const title = titles[entry.key]
        const covered = index < entries.length - 1
        crumbs.push({
            key: String(entry.key),
            title: title ? {kind: "text", ...title} : {kind: "loading"},
            onSelect: covered ? () => onView(index + 1) : step ? onStepBack : undefined,
        })
    })
    if (step) crumbs.push({key: "step", title: {kind: "text", text: step.title}})
    return entries.at(-1)?.view.parentCrumbOnly ? crumbs.slice(-2) : crumbs
}
