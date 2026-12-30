import {type ReactNode, useState} from "react"
import {createPortal} from "react-dom"

import {
    DRIVE_SORT_KEYS,
    type DriveId,
    type DriveSort,
    type DriveSortKey,
    type DriveViewMode,
} from "@agenta/entities/drive"
import {createT, useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {CheckIcon, DotsIcon} from "@agenta/ui/icons"
import {PaneIconButton} from "@agenta/ui/pane"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {
    CopyIcon,
    FilePlusIcon,
    FolderPlusIcon,
    ListIcon,
    SquaresFourIcon,
    UploadSimpleIcon,
} from "@phosphor-icons/react"

import type {DriveMenuPoint} from "./driveView"

const tNow = createT(driveBrowserCatalog)

/** Call during render. */
export const sortKeyText = (key: DriveSortKey): string => {
    switch (key) {
        case "name":
            return tNow("entityUi.driveBrowser.sortName")
        case "kind":
            return tNow("entityUi.driveBrowser.sortKind")
        case "modified":
            return tNow("entityUi.driveBrowser.sortModified")
        case "size":
            return tNow("entityUi.driveBrowser.sortSize")
    }
}

const sortDirectionText = ({key, direction}: DriveSort): string => {
    const natural = direction === "natural"
    switch (key) {
        case "name":
        case "kind":
            return natural
                ? tNow("entityUi.driveBrowser.aToZ")
                : tNow("entityUi.driveBrowser.zToA")
        case "modified":
            return natural
                ? tNow("entityUi.driveBrowser.newestFirst")
                : tNow("entityUi.driveBrowser.oldestFirst")
        case "size":
            return natural
                ? tNow("entityUi.driveBrowser.largestFirst")
                : tNow("entityUi.driveBrowser.smallestFirst")
    }
}

/** What the More menu and the phone's sheet set. */
export interface DriveViewOptions {
    view: DriveViewMode
    setView: (view: DriveViewMode) => void
    sort: DriveSort
    pickSort: (key: DriveSortKey) => void
    showHidden: boolean
    toggleHidden: () => void
    showTemporary: boolean
    toggleTemporary: () => void
}

/** A pick marked at its end; the menu stays open, so the change shows behind it. */
function CheckRow({
    role,
    checked,
    onPick,
    detail,
    children,
}: {
    role: "menuitemcheckbox" | "menuitemradio"
    checked: boolean
    onPick: () => void
    detail?: string
    children: ReactNode
}) {
    return (
        <DropdownMenuItem
            role={role}
            aria-checked={checked}
            onSelect={(event) => {
                event.preventDefault()
                onPick()
            }}
        >
            {children}
            <span className="ml-auto flex shrink-0 items-center gap-2 pl-4">
                {detail ? (
                    <span className="text-meta text-muted-foreground">{detail}</span>
                ) : null}
                <span aria-hidden className="flex size-4 items-center justify-center">
                    {checked ? <CheckIcon className="size-4" /> : null}
                </span>
            </span>
        </DropdownMenuItem>
    )
}

function ChoiceSub({label, value, children}: {label: string; value: string; children: ReactNode}) {
    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger>
                <span className="flex-1">{label}</span>
                <span className="text-meta text-muted-foreground">{value}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-44">{children}</DropdownMenuSubContent>
        </DropdownMenuSub>
    )
}

/** The ··· of a folder: how it shows, and the raw ids when the inspector is on. */
export function DriveMoreMenu({
    options,
    ids,
    onCopyId,
    disabledReason,
}: {
    options: DriveViewOptions
    ids: readonly DriveId[]
    onCopyId: (id: DriveId) => void
    disabledReason?: string
}) {
    const t = useT(driveBrowserCatalog, driveExplorerCatalog)
    const {view, setView, sort, pickSort} = options
    return (
        <HeaderMenu
            label={t("entityUi.driveBrowser.moreActions")}
            icon={<DotsIcon aria-hidden />}
            disabledReason={disabledReason}
        >
            <ChoiceSub
                label={t("entityUi.driveBrowser.view")}
                value={
                    view === "list"
                        ? t("entityUi.driveBrowser.list")
                        : t("entityUi.driveBrowser.grid")
                }
            >
                <CheckRow
                    role="menuitemradio"
                    checked={view === "list"}
                    onPick={() => setView("list")}
                >
                    <ListIcon aria-hidden />
                    {t("entityUi.driveBrowser.list")}
                </CheckRow>
                <CheckRow
                    role="menuitemradio"
                    checked={view === "grid"}
                    onPick={() => setView("grid")}
                >
                    <SquaresFourIcon aria-hidden />
                    {t("entityUi.driveBrowser.grid")}
                </CheckRow>
            </ChoiceSub>
            <ChoiceSub label={t("entityUi.driveBrowser.sortBy")} value={sortKeyText(sort.key)}>
                {DRIVE_SORT_KEYS.map((key) => (
                    <CheckRow
                        key={key}
                        role="menuitemradio"
                        checked={sort.key === key}
                        detail={sort.key === key ? sortDirectionText(sort) : undefined}
                        onPick={() => pickSort(key)}
                    >
                        {sortKeyText(key)}
                    </CheckRow>
                ))}
            </ChoiceSub>
            <DropdownMenuSeparator />
            <CheckRow
                role="menuitemcheckbox"
                checked={options.showHidden}
                onPick={options.toggleHidden}
            >
                {t("entityUi.driveExplorer.showHiddenFiles")}
            </CheckRow>
            <CheckRow
                role="menuitemcheckbox"
                checked={options.showTemporary}
                onPick={options.toggleTemporary}
            >
                {t("entityUi.driveExplorer.showTemporaryFiles")}
            </CheckRow>
            {ids.length ? (
                <>
                    <DropdownMenuSeparator />
                    {ids.map((id) => (
                        <DropdownMenuItem key={id.key} onSelect={() => onCopyId(id)}>
                            {t("entityUi.driveExplorer.copyLabel", {label: id.label})}
                        </DropdownMenuItem>
                    ))}
                </>
            ) : null}
        </HeaderMenu>
    )
}

/** What a person can add to a folder. */
export interface DriveNewActions {
    onNew: (item: "folder" | "file") => void
    onUpload: () => void
    /** Files the composer holds, waiting for a folder. */
    stagedCount: number
    onUploadStaged: () => void
}

function NewRows({actions}: {actions: DriveNewActions}) {
    const t = useT(driveBrowserCatalog)
    return (
        <>
            <DropdownMenuItem onSelect={() => actions.onNew("folder")}>
                <FolderPlusIcon aria-hidden />
                {t("entityUi.driveBrowser.newFolder")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.onNew("file")}>
                <FilePlusIcon aria-hidden />
                {t("entityUi.driveBrowser.newFile")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={actions.onUpload}>
                <UploadSimpleIcon aria-hidden />
                {t("entityUi.driveBrowser.uploadFiles")}
            </DropdownMenuItem>
            {actions.stagedCount ? (
                <DropdownMenuItem onSelect={actions.onUploadStaged}>
                    <UploadSimpleIcon aria-hidden />
                    {t("entityUi.driveBrowser.uploadStagedHere", {count: actions.stagedCount})}
                </DropdownMenuItem>
            ) : null}
        </>
    )
}

export function DriveNewMenu({
    actions,
    disabledReason,
}: {
    actions: DriveNewActions
    disabledReason?: string
}) {
    const t = useT(driveBrowserCatalog)
    return (
        <HeaderMenu
            label={t("entityUi.driveBrowser.new")}
            icon={<FilePlusIcon aria-hidden />}
            disabledReason={disabledReason}
            // A name field or the file picker takes the focus.
            keepFocus
        >
            <NewRows actions={actions} />
        </HeaderMenu>
    )
}

function HeaderMenu({
    label,
    icon,
    disabledReason,
    keepFocus = false,
    children,
}: {
    label: string
    icon: ReactNode
    disabledReason?: string
    keepFocus?: boolean
    children: ReactNode
}) {
    const [open, setOpen] = useState(false)
    if (open && disabledReason) setOpen(false)
    return (
        <DropdownMenu open={open} onOpenChange={(next) => setOpen(next && !disabledReason)}>
            <span className="inline-flex shrink-0">
                <DropdownMenuTrigger asChild>
                    <PaneIconButton label={label} disabledReason={disabledReason}>
                        {icon}
                    </PaneIconButton>
                </DropdownMenuTrigger>
            </span>
            <DropdownMenuContent
                align="end"
                className="min-w-50"
                onCloseAutoFocus={(event) => {
                    const field = document.activeElement instanceof HTMLInputElement
                    if (keepFocus && field) event.preventDefault()
                }}
            >
                {children}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** A menu at a point: the pointer, a ··· button or the entry itself. */
export function DriveMenuAt({
    at,
    onClose,
    onClosed,
    children,
}: {
    /** Null: shut. */
    at: DriveMenuPoint | null
    onClose: () => void
    /** The menu left the screen: the focus is the caller's to place. */
    onClosed: () => void
    children: ReactNode
}) {
    // The point stays while the menu fades out.
    const [last, setLast] = useState(at)
    if (at && at !== last) setLast(at)
    if (!last) return null
    return (
        <DropdownMenu open={at !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
            {createPortal(
                <DropdownMenuTrigger asChild>
                    <span
                        aria-hidden
                        tabIndex={-1}
                        className="pointer-events-none fixed size-0"
                        style={{left: last.x, top: last.y}}
                    />
                </DropdownMenuTrigger>,
                document.body,
            )}
            <DropdownMenuContent
                align={last.align}
                className="min-w-47"
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    onClosed()
                }}
            >
                {children}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** The rows of a right-click on blank space. */
export function BlankSpaceRows({
    actions,
    onCopyPath,
}: {
    /** Null: nothing can be added here. */
    actions: DriveNewActions | null
    /** Absent at the root, which has no path. */
    onCopyPath?: () => void
}) {
    const t = useT(driveExplorerCatalog)
    return (
        <>
            {actions ? <NewRows actions={actions} /> : null}
            {actions && onCopyPath ? <DropdownMenuSeparator /> : null}
            {onCopyPath ? (
                <DropdownMenuItem onSelect={onCopyPath}>
                    <CopyIcon aria-hidden />
                    {t("entityUi.driveExplorer.copyPath")}
                </DropdownMenuItem>
            ) : null}
        </>
    )
}
