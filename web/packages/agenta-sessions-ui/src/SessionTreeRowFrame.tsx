import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import type {SessionTreeRow} from "@agenta/sessions/tree"
import {cn} from "@agenta/ui/styles"

import {SessionTreeGuides, sessionTreeIndent, type SessionTreeGeometry} from "./SessionTreeGuides"
import {SessionTreeToggle} from "./SessionTreeToggle"

/** What a row needs of its tree row to draw it. */
export type SessionTreeFrameRow = Pick<
    SessionTreeRow<unknown>,
    | "id"
    | "columns"
    | "drop"
    | "depth"
    | "detached"
    | "startedBy"
    | "talkHidden"
    | "childCount"
    | "descendantCount"
    | "collapsed"
>

/** What a row says of the session that started it, when the row is not drawn under it. */
export const useSessionTreeStartedBy = () => {
    const t = useT(sessionsRowsCatalog)
    return (row: Pick<SessionTreeFrameRow, "detached" | "startedBy"> | undefined): string | null =>
        row?.startedBy
            ? t("sessions.rows.startedBy", {title: row.startedBy})
            : row?.detached
              ? t("sessions.rows.startedOutsideList")
              : null
}

/**
 * One row's place in a session tree: its guides, the indent before its content, and the toggle of
 * a parent row. Render it inside the row's positioned box; `children` is the row's own content.
 */
export const SessionTreeRowFrame = ({
    row,
    geometry,
    onToggle,
    children,
    className,
    toggleClassName,
}: {
    /** Absent: a row outside any tree, with no guides, indent or toggle. */
    row?: SessionTreeFrameRow
    geometry: SessionTreeGeometry
    onToggle: (id: string) => void
    children: ReactNode
    className?: string
    /** Room the toggle keeps from controls that float over the row's right edge. */
    toggleClassName?: string
}) => {
    const startedByOf = useSessionTreeStartedBy()
    if (!row)
        return (
            <span className={cn("group/tree flex min-w-0 flex-1 items-center", className)}>
                <span className="flex min-w-0 flex-1 items-center">{children}</span>
            </span>
        )
    const startedBy = startedByOf(row)
    return (
        <>
            <SessionTreeGuides
                columns={row.columns}
                drop={row.drop}
                depth={row.depth}
                geometry={geometry}
            />
            <span
                className={cn("group/tree flex min-w-0 flex-1 items-center", className)}
                style={{paddingLeft: sessionTreeIndent(geometry, row.depth)}}
            >
                {startedBy ? <span className="sr-only">{startedBy}</span> : null}
                <span className="flex min-w-0 flex-1 items-center">{children}</span>
                {row.childCount > 0 ? (
                    <SessionTreeToggle
                        collapsed={row.collapsed}
                        count={row.descendantCount}
                        talking={row.talkHidden}
                        onToggle={() => onToggle(row.id)}
                        className={toggleClassName}
                    />
                ) : null}
            </span>
        </>
    )
}
