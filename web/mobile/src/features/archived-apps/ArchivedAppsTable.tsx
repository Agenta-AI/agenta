import type {ReactNode} from "react"

import {
    ListTable,
    type ListTableColumn,
    type ListTableSelection,
    useListTableFits,
} from "@agenta/ui/list-table"

import {ArchivedAppRowCells} from "./ArchivedAppRowCells"
import type {ArchivedAppRow} from "./archivedAppsView"

const NAME_COLUMN: ListTableColumn = {key: "name", label: "Name", width: "minmax(160px,2fr)"}
const CREATED_COLUMN: ListTableColumn = {
    key: "created",
    label: "Created at",
    width: "minmax(150px,1fr)",
}
const TYPE_COLUMN: ListTableColumn = {key: "type", label: "Type", width: "minmax(96px,1fr)"}
const ARCHIVED_AT_COLUMN = (width: string): ListTableColumn => ({
    key: "archivedAt",
    label: "Archived at",
    width,
})
const ARCHIVED_BY_COLUMN: ListTableColumn = {
    key: "archivedBy",
    label: "Archived by",
    width: "minmax(120px,1fr)",
}
const ACTIONS_COLUMN: ListTableColumn = {
    key: "actions",
    label: "Actions",
    srOnly: true,
    width: "24px",
}

const WIDE_COLUMNS: ListTableColumn[] = [
    NAME_COLUMN,
    CREATED_COLUMN,
    TYPE_COLUMN,
    ARCHIVED_AT_COLUMN("minmax(150px,1fr)"),
    ARCHIVED_BY_COLUMN,
    ACTIONS_COLUMN,
]
// A phone keeps the name and the archive date, as the agents roster drops Owner.
const NARROW_COLUMNS: ListTableColumn[] = [NAME_COLUMN, ARCHIVED_AT_COLUMN("96px"), ACTIONS_COLUMN]

/** Narrower than this, the table shows the name and the archive date only. */
const WIDE_MIN_WIDTH = 840

/**
 * The archived apps in the shared list frame. A row opens the app overview while that view is on
 * (`onOpenOverview`); otherwise rows are not clickable.
 */
export const ArchivedAppsTable = ({
    rows,
    projectId,
    canRestore,
    isLoading,
    empty,
    selection,
    onOpenOverview,
}: {
    rows: ArchivedAppRow[]
    projectId: string
    canRestore: boolean
    isLoading: boolean
    empty: ReactNode
    selection?: ListTableSelection<ArchivedAppRow>
    onOpenOverview?: (row: ArchivedAppRow) => void
}) => {
    // The table's own width, not the window's: an open right pane narrows it too.
    const {ref: tableRef, fits} = useListTableFits(WIDE_MIN_WIDTH)
    const narrow = !fits

    return (
        <ListTable
            ref={tableRef}
            columns={narrow ? NARROW_COLUMNS : WIDE_COLUMNS}
            minWidth={narrow ? 300 : WIDE_MIN_WIDTH}
            stickyHeader
            loading={isLoading}
            groups={[{key: "all", label: null, rows}]}
            rowKey={(row) => row.id}
            empty={empty}
            selection={selection}
            onOpenRow={onOpenOverview}
            renderRow={(row) => (
                <ArchivedAppRowCells
                    row={row}
                    projectId={projectId}
                    narrow={narrow}
                    canRestore={canRestore}
                    onOpenOverview={onOpenOverview}
                />
            )}
        />
    )
}
