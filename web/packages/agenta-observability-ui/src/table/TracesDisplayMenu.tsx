import {useMemo} from "react"

import {TableDisplayMenu, useTableView} from "@agenta/ui/table"

import {useEvaluatorSlugs} from "../columns/useEvaluatorSlugs"

import {TracesColumnsPanel} from "./TracesColumnsPanel"
import {
    DEFAULT_TRACES_VIEW,
    parseTracesView,
    setTracesColumnsHidden,
    TRACES_VIEW_KEY,
    tracesHiddenCount,
    tracesHiddenKeys,
    tracesWithDensity,
    type TracesView,
} from "./tracesView"

/** The traces table view, kept in this browser. The host passes it to the menu and the table. */
export const useTracesView = () =>
    useTableView(TRACES_VIEW_KEY, parseTracesView, DEFAULT_TRACES_VIEW)

/** The Display menu of the traces table: the shared table menu with the traces columns. */
export const TracesDisplayMenu = ({
    view,
    onViewChange,
}: {
    view: TracesView
    onViewChange: (change: (current: TracesView) => TracesView) => void
}) => {
    const slugs = useEvaluatorSlugs()
    const hidden = useMemo(() => tracesHiddenKeys(view, slugs), [view, slugs])
    return (
        <TableDisplayMenu
            density={view.density}
            rowHeight={view.rowHeight}
            hiddenCount={tracesHiddenCount(hidden)}
            onDensity={(density) => onViewChange((current) => tracesWithDensity(current, density))}
            onRowHeight={(rowHeight) => onViewChange((current) => ({...current, rowHeight}))}
            onResetWidths={() => onViewChange((current) => ({...current, widths: {}}))}
            columns={
                <TracesColumnsPanel
                    evaluatorSlugs={slugs}
                    hidden={hidden}
                    onHide={(key, hide) =>
                        onViewChange((current) =>
                            setTracesColumnsHidden(current, slugs, [key], hide),
                        )
                    }
                />
            }
        />
    )
}

export default TracesDisplayMenu
