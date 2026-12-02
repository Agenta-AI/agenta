import {UserAuthorLabel} from "@agenta/entities/shared/user"
import {workflowAppTypeAtomFamily} from "@agenta/entities/workflow"
import {WorkflowTypeTag} from "@agenta/entity-ui/workflow"
import {DotsVerticalIcon} from "@agenta/ui/icons"
import {formatListDateTime} from "@agenta/ui/list-table"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {ArrowCounterClockwise, ArrowSquareOut} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {AppTypeIcon} from "@/components/AppTypeIcon"

import {formatDay, type ArchivedAppRow} from "./archivedAppsView"
import {useRestoreArchivedApp} from "./useRestoreArchivedApp"

/**
 * One archived app's cells, in column order. A component rather than a closure in `renderRow`
 * because the row holds the restore guard.
 */
export const ArchivedAppRowCells = ({
    row,
    projectId,
    narrow,
    canRestore,
    onOpenOverview,
}: {
    row: ArchivedAppRow
    projectId: string
    /** A phone shows the name and the archive date only. */
    narrow: boolean
    /** Restoring needs `edit_workflows`; without it the row has no menu. */
    canRestore: boolean
    /** Absent while the app overview view is off: the menu then has Restore only. */
    onOpenOverview?: (row: ArchivedAppRow) => void
}) => {
    const appType = useAtomValue(workflowAppTypeAtomFamily(row.id))
    const {restore, restoring} = useRestoreArchivedApp(projectId)

    return (
        <>
            <span className="flex min-w-0 items-center gap-2">
                <AppTypeIcon appType={appType} />
                <span
                    className="truncate text-body font-medium leading-[18px] text-foreground"
                    title={row.name}
                >
                    {row.name}
                </span>
            </span>

            {narrow ? null : (
                <span className="block truncate text-label text-muted-foreground">
                    {formatListDateTime(row.createdAt)}
                </span>
            )}
            {narrow ? null : (
                <span className="flex min-w-0">
                    <WorkflowTypeTag isEvaluator={false} workflowType={appType} />
                </span>
            )}

            <span className="block truncate text-label text-muted-foreground">
                {/* A phone has 96px for the date, so it keeps the day without the time. */}
                {narrow ? formatDay(row.archivedAt) : formatListDateTime(row.archivedAt)}
            </span>
            {narrow ? null : (
                <span className="block min-w-0 truncate text-label text-muted-foreground">
                    <UserAuthorLabel
                        userId={row.archivedById}
                        showYouLabel
                        showAvatar
                        fallback="—"
                    />
                </span>
            )}

            <span
                className="flex justify-end"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
            >
                {canRestore || onOpenOverview ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                aria-label="App actions"
                                className="relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground after:absolute after:-inset-1.5 after:content-[''] hover:bg-accent hover:text-foreground"
                            >
                                <DotsVerticalIcon />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-max min-w-40">
                            {onOpenOverview ? (
                                <DropdownMenuItem onSelect={() => onOpenOverview(row)}>
                                    <ArrowSquareOut size={16} />
                                    Open overview
                                </DropdownMenuItem>
                            ) : null}
                            {canRestore ? (
                                <DropdownMenuItem
                                    disabled={restoring}
                                    onSelect={() => void restore(row.id)}
                                >
                                    <ArrowCounterClockwise size={16} />
                                    Restore
                                </DropdownMenuItem>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
            </span>
        </>
    )
}
