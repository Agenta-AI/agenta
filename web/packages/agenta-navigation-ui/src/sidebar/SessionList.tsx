import {useEffect, useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {
    SidebarListGroup,
    SidebarListSection,
    SidebarListTail,
    SidebarSessionItem,
} from "@agenta/navigation/sidebar"
import {CaretDownIcon} from "@agenta/ui/icons"
import {HeightCollapse} from "@agenta/ui/layout"
import {ArrowsOutLineVerticalIcon, PlusIcon} from "@phosphor-icons/react"
import Link from "next/link"

import {dragAttributes} from "./drag"
import {GLIDE_ROW, GlideArea} from "./GlideArea"
import {Heading} from "./Heading"
import {ListAction, ListActionSlot} from "./ListAction"
import {FailureLine, LoadingList, LoadingRows, NoteLine} from "./ListLines"
import {isModifiedClick, RowLink} from "./RowLink"
import {SessionRow} from "./SessionRow"
import {SidebarIconButton} from "./SidebarIconButton"
import {useSidebarView} from "./view"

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

/**
 * The list's own control where this heading is on top, the way in, then New session at the edge.
 * On a phone the header has the first, and the name is the second.
 */
const GroupActions = ({group}: {group: SidebarListGroup}) => {
    const phone = useSidebarView().surface === "phone"
    return (
        <>
            {phone ? null : <ListActionSlot />}
            {group.enter && !phone ? (
                <SidebarIconButton
                    label={group.enter.label}
                    tooltip={false}
                    onClick={group.enter.onClick}
                >
                    <ArrowsOutLineVerticalIcon />
                </SidebarIconButton>
            ) : null}
            {group.add ? (
                <SidebarIconButton
                    label={group.add.label}
                    tooltip={false}
                    className="ag-sb-edge"
                    asChild
                >
                    <Link
                        href={group.add.link}
                        prefetch={false}
                        onClick={(event) => {
                            if (!isModifiedClick(event)) group.add?.onClick?.(event)
                        }}
                    >
                        <PlusIcon />
                    </Link>
                </SidebarIconButton>
            ) : null}
        </>
    )
}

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

const SessionGroup = ({group, selectedKey}: {group: SidebarListGroup; selectedKey?: string}) => {
    const {open, rows, failure} = group
    const branches = useMemo(() => toBranches(rows), [rows])
    // A closed group still shows the open session.
    const kept = open ? undefined : rows.find((row) => row.key === selectedKey)
    return (
        <div {...dragAttributes(group.drag)} className="ag-sb-group" data-open={open}>
            <Heading
                title={group.title}
                icon={group.icon}
                mark={group.mark}
                open={open}
                onToggle={group.onToggle}
                enter={group.enter}
                actions={<GroupActions group={group} />}
            />
            <HeightCollapse open={open} fold lazy>
                {() => (
                    <div className="ag-sb-list">
                        {branches.map((branch) => (
                            <Branch
                                key={branch[0].key}
                                rows={branch}
                                open={open}
                                selectedKey={selectedKey}
                            />
                        ))}
                        {failure ? <FailureLine {...failure} /> : null}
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
            return <LoadingList icons={state.icons} />
        case "empty":
            return null
        case "no-match":
            return <NoteLine text={state.text} className="ag-sb-beside-action" />
        case "failed":
            return <FailureLine {...state} />
        case "ready":
            return (
                <div className="ag-sb-fade">
                    {state.groups.map((group) => (
                        <SessionGroup key={group.key} group={group} selectedKey={selectedKey} />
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

/** The sessions under the pages, in the one state they are in. */
export const SessionList = ({
    section,
    selectedKey,
}: {
    section: SidebarListSection
    selectedKey?: string
}) => {
    const t = useT(sidebarCatalog)
    const {state} = section
    // On a phone it is in the header.
    const action = useSidebarView().surface === "phone" ? undefined : section.action
    if (state.kind === "empty") return null
    return (
        <GlideArea
            role="region"
            aria-label={t("sidebar.sessions")}
            className="ag-sb-sessions pb-2"
            data-action-on={action?.active || undefined}
        >
            {action && (state.kind === "loading" || state.kind === "no-match") ? (
                <div className="ag-sb-list-line">
                    <ListActionSlot />
                </div>
            ) : null}
            <ListBody state={state} selectedKey={selectedKey} />
            {/* After the headings, whose slots it needs. */}
            {action && state.kind !== "failed" ? <ListAction>{action.button}</ListAction> : null}
        </GlideArea>
    )
}
