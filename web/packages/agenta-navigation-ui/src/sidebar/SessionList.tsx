import {useEffect, useMemo, useState, type CSSProperties} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {
    SidebarListGroup,
    SidebarListSection,
    SidebarListTail,
    SidebarSessionItem,
} from "@agenta/navigation/sidebar"
import {HeightCollapse} from "@agenta/ui/layout"
import {ArrowsOutLineVerticalIcon, CaretDownIcon, PlusIcon} from "@phosphor-icons/react"
import Link from "next/link"

import {dragAttributes} from "./drag"
import {GLIDE_ROW, GlideArea} from "./GlideArea"
import {Heading} from "./Heading"
import {FailureLine, LoadingList, LoadingRows, NoteLine} from "./ListLines"
import {RowLink} from "./RowLink"
import {SessionRow} from "./SessionRow"
import {SidebarIconButton} from "./SidebarIconButton"

/** A session with the sessions it started: they move as one. */
const toBranches = (rows: readonly SidebarSessionItem[]): SidebarSessionItem[][] => {
    const branches: SidebarSessionItem[][] = []
    for (const row of rows) {
        const branch = branches.at(-1)
        if (branch && row.tree && row.tree.row.depth > 0) branch.push(row)
        else branches.push([row])
    }
    return branches
}

const GroupActions = ({group}: {group: SidebarListGroup}) => (
    <>
        {group.add ? (
            <SidebarIconButton label={group.add.label} asChild>
                <Link href={group.add.link} prefetch={false} onClick={group.add.onClick}>
                    <PlusIcon />
                </Link>
            </SidebarIconButton>
        ) : null}
        {group.enter ? (
            <SidebarIconButton label={group.enter.label} onClick={group.enter.onClick}>
                <ArrowsOutLineVerticalIcon />
            </SidebarIconButton>
        ) : null}
    </>
)

/** A root and the sessions it started. Rows that come later, from its caret, grow into place. */
const Branch = ({
    rows,
    open,
    selectedKey,
}: {
    rows: readonly SidebarSessionItem[]
    /** The rows of a closed group take no drag. */
    open: boolean
    selectedKey?: string
}) => {
    const [live, setLive] = useState(false)
    useEffect(() => setLive(true), [])
    return (
        <div
            {...(open ? dragAttributes(rows[0].drag) : undefined)}
            data-live={live || undefined}
            className="ag-sb-list ag-sb-family"
        >
            {rows.map((row) => (
                <SessionRow key={row.key} session={row} current={row.key === selectedKey} />
            ))}
        </div>
    )
}

const SessionGroup = ({
    group,
    first,
    selectedKey,
}: {
    group: SidebarListGroup
    first: boolean
    selectedKey?: string
}) => {
    const {open, rows, failure} = group
    const branches = useMemo(() => toBranches(rows), [rows])
    // A closed group still shows the open session.
    const kept = open ? undefined : rows.find((row) => row.key === selectedKey)
    const actions = Number(Boolean(group.add)) + Number(Boolean(group.enter))
    return (
        <div
            {...dragAttributes(group.drag)}
            className="ag-sb-group"
            data-open={open}
            data-first={first || undefined}
            data-actions={actions}
        >
            <Heading
                title={group.title}
                open={open}
                onToggle={group.onToggle}
                actions={actions ? <GroupActions group={group} /> : null}
            />
            <HeightCollapse open={open} fold lazy>
                {() => (
                    <div className="ag-sb-list">
                        {failure ? <FailureLine {...failure} /> : null}
                        {branches.map((branch) => (
                            <Branch
                                key={branch[0].key}
                                rows={branch}
                                open={open}
                                selectedKey={selectedKey}
                            />
                        ))}
                    </div>
                )}
            </HeightCollapse>
            {kept ? (
                <div className="ag-sb-list ag-sb-fade">
                    <SessionRow session={kept} current />
                </div>
            ) : null}
        </div>
    )
}

const OLDER_BARS = ["w-27", "w-33", "w-23"]

const ListTail = ({tail}: {tail: SidebarListTail}) => {
    switch (tail.kind) {
        case "none":
            return null
        case "loading":
            return (
                <div className="pt-0.5">
                    <LoadingRows widths={OLDER_BARS} />
                </div>
            )
        case "failed":
            return <FailureLine {...tail} className="mt-2.5" />
        case "more":
            return (
                <div className="pt-0.5">
                    <div {...GLIDE_ROW} className="ag-sb-row">
                        <RowLink onClick={tail.onSelect}>
                            <span className="truncate">{tail.text}</span>
                            <CaretDownIcon size={12} />
                        </RowLink>
                    </div>
                </div>
            )
        default: {
            const unknown: never = tail
            return unknown
        }
    }
}

const ListBody = ({
    state,
    selectedKey,
}: {
    state: SidebarListSection["state"]
    selectedKey?: string
}) => {
    switch (state.kind) {
        case "loading":
            return <LoadingList />
        case "empty":
            return null
        case "no-match":
            return <NoteLine text={state.text} className="pr-16" />
        case "failed":
            return <FailureLine {...state} />
        case "ready":
            return (
                <div className="ag-sb-fade">
                    {state.groups.map((group, index) => (
                        <SessionGroup
                            key={group.key}
                            group={group}
                            first={index === 0}
                            selectedKey={selectedKey}
                        />
                    ))}
                    <ListTail tail={state.tail} />
                </div>
            )
        default: {
            const unknown: never = state
            return unknown
        }
    }
}

/** The width of a heading's own controls: the list's control stands left of them. */
const actionInset = ({state}: SidebarListSection): CSSProperties | undefined => {
    const first = state.kind === "ready" ? state.groups[0] : undefined
    const count = Number(Boolean(first?.add)) + Number(Boolean(first?.enter))
    return count ? ({"--sb-action-count": count} as CSSProperties) : undefined
}

/** The sessions under the pages, in the one state they are in. */
export const SessionList = ({
    section,
    selectedKey,
}: {
    section: SidebarListSection
    selectedKey?: string
}) => {
    const t = useT(sidebarCatalog)
    const {state, action} = section
    if (state.kind === "empty") return null
    return (
        <GlideArea
            role="region"
            aria-label={t("sidebar.sessions")}
            className="ag-sb-sessions pb-2"
            data-action-on={action?.active || undefined}
        >
            {action && state.kind !== "failed" ? (
                <div className="ag-sb-list-action" style={actionInset(section)}>
                    <span>{action.button}</span>
                </div>
            ) : null}
            <ListBody state={state} selectedKey={selectedKey} />
        </GlideArea>
    )
}
