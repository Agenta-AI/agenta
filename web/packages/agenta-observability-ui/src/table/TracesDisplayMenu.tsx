import {useCallback, useMemo} from "react"

import {TableDisplayMenu, useTableView} from "@agenta/ui/table"

import {useEvaluatorSlugs} from "../columns/useEvaluatorSlugs"

import {LazyTracesColumnsPanel} from "./LazyTracesColumnsPanel"
import {
    DEFAULT_TRACES_VIEW,
    parseTracesView,
    setTracesColumnsHidden,
    TRACES_VIEW_KEY,
    tracesHiddenCount,
    tracesHiddenKeys,
    tracesWithDensity,
    tracesWithResetLayout,
    type TracesView,
} from "./tracesView"

type TracesViewChange = (change: (current: TracesView) => TracesView) => void

/** The traces table view, kept in this browser. The host passes it to the menu and the table. */
export const useTracesView = () =>
    useTableView(TRACES_VIEW_KEY, parseTracesView, DEFAULT_TRACES_VIEW)

/**
 * What the Columns panel shows and changes, for the Display menu and the table's gear alike: the
 * evaluators on the loaded rows, the hidden columns, and the hide and reset actions.
 */
export const useTracesColumnChoices = (view: TracesView, onViewChange: TracesViewChange) => {
    const slugs = useEvaluatorSlugs()
    const {hide, show} = view
    // Not on the whole view: a width drag must not change the hidden set.
    const hidden = useMemo(() => tracesHiddenKeys({hide, show}, slugs), [hide, show, slugs])
    const onHide = useCallback(
        (keys: string[], hidden: boolean) =>
            onViewChange((current) => setTracesColumnsHidden(current, slugs, keys, hidden)),
        [onViewChange, slugs],
    )
    const onResetLayout = useCallback(() => onViewChange(tracesWithResetLayout), [onViewChange])
    return {slugs, hidden, onHide, onResetLayout}
}

/** The Display menu of the traces table: the shared table menu with the traces columns. */
export const TracesDisplayMenu = ({
    view,
    onViewChange,
}: {
    view: TracesView
    onViewChange: TracesViewChange
}) => {
    const {slugs, hidden, onHide, onResetLayout} = useTracesColumnChoices(view, onViewChange)
    return (
        <TableDisplayMenu
            density={view.density}
            rowHeight={view.rowHeight}
            hiddenCount={tracesHiddenCount(hidden)}
            onDensity={(density) => onViewChange((current) => tracesWithDensity(current, density))}
            onRowHeight={(rowHeight) => onViewChange((current) => ({...current, rowHeight}))}
            onResetWidths={() => onViewChange((current) => ({...current, widths: {}}))}
            columns={
                <LazyTracesColumnsPanel
                    evaluatorSlugs={slugs}
                    hidden={hidden}
                    onHide={onHide}
                    onResetLayout={onResetLayout}
                />
            }
        />
    )
}

export default TracesDisplayMenu
