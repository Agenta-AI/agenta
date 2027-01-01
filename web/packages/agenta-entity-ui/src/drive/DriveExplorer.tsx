/** The drive explorer: one header over a list, a grid or the open file. */
import {
    type KeyboardEvent,
    type MouseEvent,
    type ReactNode,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react"

import {
    ancestorPaths,
    canWriteAt,
    compareEntryNames,
    type DriveId,
    type DriveScope,
    type DriveTreeNode,
    driveNavAction,
    type DroppedFile,
    isEditableTarget,
    joinPath,
    listDriveRows,
    nameOf,
    parentOf,
    searchDriveTree,
    type SessionDriveData,
    sortDriveEntries,
    useDriveFilters,
    useDriveLocation,
    useDriveUploads,
} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {LoadErrorBanner, RowMenuItems} from "@agenta/ui/composed"
import {PaneConfirmDialog, usePaneLayout} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/ui"

import {DriveFileView} from "./DriveFileView"
import {useCopyDrivePath, useCopyText, useDriveItemDownload} from "./driveItemActions"
import {DriveQuickLookColumn} from "./DriveQuickLookColumn"
import {DriveBannerRow, DriveEmpty, type DriveEmptyReason} from "./explorer/DriveBodyStates"
import {DropChip, DropFrame} from "./explorer/DriveDropOverlay"
import {DriveExplorerHeader} from "./explorer/DriveExplorerHeader"
import {DriveGrid} from "./explorer/DriveGrid"
import {DriveList} from "./explorer/DriveList"
import {
    BlankSpaceRows,
    DriveMenuAt,
    type DriveNewActions,
    type DriveViewOptions,
} from "./explorer/DriveMenus"
import {DriveSkeleton} from "./explorer/DriveSkeleton"
import {type DriveMenuPoint, type DriveView, DriveViewProvider} from "./explorer/driveView"
import {useDriveMenuRows} from "./explorer/useDriveMenuRows"
import {useDriveNaming} from "./explorer/useDriveNaming"
import {focusedEntry} from "./explorer/useEntryKeys"
import {useFreshEntries} from "./explorer/useFreshEntries"
import {
    type DriveBodyChrome,
    DriveBodyChromeProvider,
    type DriveOpenFile,
    PLAIN_CHROME,
} from "./openFile"
import {PreviewCommentModeProvider, usePreviewCommentMode} from "./previewCommentMode"
import {LinesSkeleton} from "./previews/PreviewSkeleton"
import {useDriveListing} from "./useDriveListing"
import {useDrivePasteUpload} from "./useDrivePasteUpload"
import {useDriveWrites} from "./useDriveWrites"
import {useRetriedFailure} from "./useRetriedFailure"
import {useSelectionReveal} from "./useSelectionReveal"
import {useUploadReveal} from "./useUploadReveal"

export type {DriveId, DriveScope} from "@agenta/entities/drive"

/** The open place, for a host that mirrors it in the URL. */
export interface DriveLinkItem {
    path: string
    isFolder: boolean
}

export interface DriveExplorerProps {
    drive: SessionDriveData
    /** "session": a conversation's volume, which the agent fills. */
    scope?: DriveScope
    initialPath?: string | null
    /** Bump to open the same `initialPath` again. */
    initialPathSeq?: number
    /** A path known to be a folder before its level loads (a folder deep link). */
    folderHint?: string | null
    onSelectionChange?: (item: DriveLinkItem) => void
    /** The way out above the root: a phone's Back, or the page that lists the drives. */
    parent?: {label: string; onOpen: () => void}
    /** The root's name. Default: "All files". */
    rootLabel?: string
    /** Raw ids for the ··· menu, when the inspector is on. */
    driveIds?: readonly DriveId[]
    /** Files the composer holds, unwritten until the person picks a folder for them. */
    stagedFiles?: DroppedFile[]
    onStagedChange?: (files: DroppedFile[]) => void
    /** Open and download only. A phone always is. */
    readOnly?: boolean
}

const NO_IDS: readonly DriveId[] = []

type OpenMenu =
    | {kind: "entry"; path: string; at: DriveMenuPoint}
    | {kind: "blank"; at: DriveMenuPoint}

export function DriveExplorer(props: DriveExplorerProps) {
    return (
        <PreviewCommentModeProvider>
            <Explorer {...props} />
        </PreviewCommentModeProvider>
    )
}

function Explorer({
    drive,
    scope = "session",
    initialPath,
    initialPathSeq,
    folderHint,
    onSelectionChange,
    parent,
    rootLabel,
    driveIds = NO_IDS,
    stagedFiles,
    onStagedChange,
    readOnly: hostReadOnly = false,
}: DriveExplorerProps) {
    const t = useT(driveExplorerCatalog, driveBrowserCatalog)
    const layout = usePaneLayout()
    const touch = layout.kind === "phone"
    const page = layout.kind === "page"
    const readOnly = hostReadOnly || touch
    const root = useRef<HTMLDivElement>(null)
    const searchField = useRef<HTMLInputElement>(null)
    const filePicker = useRef<HTMLInputElement>(null)

    const filters = useDriveFilters()
    const {search, setSearch, deferredSearch, sort, view, setShowHidden, setShowGitignored} =
        filters
    const {path, open, replace, step, goUp, selected, setSelected} = useDriveLocation({
        mountId: drive.mount?.id ?? "",
        initialPath,
        initialPathSeq,
    })
    const [searchOpen, setSearchOpen] = useState(false)
    const searching = deferredSearch !== ""
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
    // The last menu keeps its rows while it fades out.
    const [menu, setMenu] = useState<OpenMenu | null>(null)
    const [menuOpen, setMenuOpen] = useState(false)
    const openMenu = useCallback((next: OpenMenu) => {
        setMenu(next)
        setMenuOpen(true)
    }, [])
    const [deleting, setDeleting] = useState<DriveTreeNode | null>(null)
    const [deleteOpen, setDeleteOpen] = useState(false)
    const [chrome, setChrome] = useState<DriveBodyChrome>(PLAIN_CHROME)
    const comments = usePreviewCommentMode()

    const leaveSearch = useCallback(() => {
        setSearch("")
        setSearchOpen(false)
    }, [setSearch])
    const openPath = useCallback(
        (next: string) => {
            leaveSearch()
            open(next)
        },
        [leaveSearch, open],
    )

    // --- What the drive holds ---------------------------------------------------------------
    const writes = useDriveWrites(drive)
    // A finished upload can only be told from a hidden one against the listing below.
    const reveal = useRef<(paths: string[]) => void>(() => undefined)
    const {fresh, add: addFresh} = useFreshEntries(`${path}/${sort.key}/${sort.direction}`)
    const onUploaded = useCallback(
        (paths: string[]) => {
            reveal.current(paths)
            paths.forEach(addFresh)
            const first = [...paths].sort((a, b) => compareEntryNames(nameOf(a), nameOf(b)))[0]
            setSelected(first ?? null)
        },
        [addFresh, setSelected],
    )
    const uploads = useDriveUploads({
        drive,
        enabled: !readOnly,
        openFolder: openPath,
        stagedFiles,
        onStagedChange,
        onUploaded,
        onRefused: writes.refuse,
    })
    const {uploadByPath, uploadInto, staged, drop} = uploads
    const listing = useDriveListing({
        drive,
        uploadFiles: uploads.uploadFiles,
        path,
        folderHint,
        expanded,
        searching,
        showTemporary: filters.showTemporary,
        showHidden: filters.showHidden,
        showGitignored: filters.showGitignored,
    })
    const {lazy, tree, nodeByPath, isFolder, levelOf, isTemporary} = listing
    const reveals = {
        files: lazy.files,
        loadedDirs: lazy.loadedDirs,
        fetchingDirs: lazy.fetchingDirs,
        inGitScope: listing.inGitScope,
        showHidden: filters.showHidden,
        setShowHidden,
        showGitignored: filters.showGitignored,
        setShowGitignored,
    }
    reveal.current = useUploadReveal(reveals)
    useSelectionReveal({selectedPath: path, ...reveals})

    const onMoveRef = useRef(onSelectionChange)
    onMoveRef.current = onSelectionChange
    useEffect(() => onMoveRef.current?.({path, isFolder}), [path, isFolder])
    const resolved = path ? drive.resolveMount(path) : null
    const fileKey = `${resolved?.mount?.id ?? ""}:${path}`
    // Another place leaves the comment mode.
    const {setEnabled: setCommenting} = comments
    useEffect(() => setCommenting(false), [setCommenting, isFolder, fileKey])

    const folder = isFolder ? path : parentOf(path)
    const folderNodes = useMemo(
        () => (folder === "" ? tree : (nodeByPath.get(folder)?.children ?? [])),
        [folder, tree, nodeByPath],
    )
    // What is being uploaded shows on top with what just landed.
    const onTop = useMemo(
        () => (uploadByPath.size ? new Set([...fresh, ...uploadByPath.keys()]) : fresh),
        [fresh, uploadByPath],
    )
    const sortNodes = useCallback(
        (nodes: readonly DriveTreeNode[]) => sortDriveEntries(nodes, sort, onTop),
        [sort, onTop],
    )
    const nodes = useMemo(
        () =>
            searching ? searchDriveTree(tree, deferredSearch, sortNodes) : sortNodes(folderNodes),
        [searching, tree, deferredSearch, sortNodes, folderNodes],
    )
    const rows = useMemo(
        () =>
            searching || !page || view === "grid"
                ? nodes.map((node) => ({kind: "entry" as const, node, depth: 0, open: false}))
                : listDriveRows(folderNodes, {expanded, levelOf, sort: sortNodes}),
        [searching, page, view, nodes, folderNodes, expanded, levelOf, sortNodes],
    )
    // Only while it shows: a search or a closed folder can hide it.
    const selectedNode = rows
        .flatMap((row) => (row.kind === "entry" ? [row.node] : []))
        .find((node) => node.path === selected)

    // --- Writes -----------------------------------------------------------------------------
    const canAdd = uploads.canUpload && canWriteAt(drive, folder)
    const canChange = useCallback(
        (at: string) => !readOnly && writes.canChange(at),
        [readOnly, writes],
    )
    /** The entry, else the first one, else the explorer, so its keys always work. */
    const focusEntry = useCallback((at: string | null) => {
        const explorer = root.current
        const before = document.activeElement
        // A row can mount some frames later: a listing that refreshes, a scroll, a search that ends.
        let frames = 15
        const focus = () => {
            // The person went somewhere else in the meantime.
            if (!explorer?.isConnected || takenBy(document.activeElement, before)) return
            const entry =
                at === null
                    ? null
                    : explorer.querySelector<HTMLElement>(`[data-drive-entry="${CSS.escape(at)}"]`)
            if (at !== null && !entry && frames-- > 0) return void requestAnimationFrame(focus)
            const first = explorer.querySelector<HTMLElement>("[data-drive-entry]")
            ;(entry ?? first ?? explorer).focus({preventScroll: true})
        }
        requestAnimationFrame(focus)
    }, [])
    // After a name field: a person who clicked into other text keeps the focus there.
    const returnFocus = useCallback(
        (at: string | null) =>
            requestAnimationFrame(() => {
                const active = document.activeElement
                // The page or the pane around the explorer has it when the field went away.
                const lost = !active || active.contains(root.current)
                if (lost || (root.current?.contains(active) && !isEditableTarget(active)))
                    focusEntry(at)
            }),
        [focusEntry],
    )
    const {draft} = chrome
    // Folders made here and still empty can take another name.
    const madeFolders = useRef(new Set<string>())
    // A rename can land after the person left the file.
    const openRef = useRef(path)
    openRef.current = path
    const {naming, moving, startNew, startRename} = useDriveNaming({
        writes,
        enabled: !readOnly,
        siblingsOf: useCallback(
            (at: string) =>
                (at === "" ? tree : (nodeByPath.get(at)?.children ?? [])).map((n) => n.name),
            [tree, nodeByPath],
        ),
        beforeRename: useCallback(
            async (at: string) => {
                if (at !== path || !draft) return true
                // Twice: for what was typed while the first write ran. Then the text takes no more.
                return (await draft.flush()) && draft.flush()
            },
            [path, draft],
        ),
        onCreated: useCallback(
            (item: "folder" | "file", at: string) => {
                if (item === "folder") madeFolders.current.add(at)
                addFresh(at)
                setSelected(at)
                returnFocus(at)
            },
            [addFresh, setSelected, returnFocus],
        ),
        onRenamed: useCallback(
            (from: string, to: string) => {
                if (from === openRef.current) return replace(to)
                if (madeFolders.current.delete(from)) madeFolders.current.add(to)
                setSelected(to)
                returnFocus(to)
            },
            [replace, setSelected, returnFocus],
        ),
        onCancelled: useCallback(
            (renamed: string | null) => {
                returnFocus(renamed ?? selected)
            },
            [returnFocus, selected],
        ),
    })
    const startNewHere = useCallback(
        (item: "folder" | "file") => {
            leaveSearch()
            startNew(item, folder)
        },
        [leaveSearch, startNew, folder],
    )
    const newActions: DriveNewActions = {
        onNew: startNewHere,
        onUpload: () => filePicker.current?.click(),
        stagedCount: staged.length,
        onUploadStaged: () => {
            uploadInto(staged, folder)
            onStagedChange?.([])
        },
    }

    const askDelete = (at: string) => {
        const node = nodeByPath.get(at)
        setDeleting(node ?? {name: nameOf(at), path: at, isFolder: false, children: []})
        setDeleteOpen(true)
    }
    const removed = useRef(false)
    const confirmDelete = async (): Promise<boolean> => {
        if (!deleting) return true
        const {path: gone} = deleting
        const shown = nodes.map((node) => node.path)
        const at = shown.indexOf(gone)
        const next = shown[at + 1] ?? shown[at - 1] ?? null
        const holdsOpen = path === gone || path.startsWith(`${gone}/`)
        // Saved first, so a delete that fails loses no text and no autosave runs after it.
        if (holdsOpen) await draft?.flush()
        removed.current = await writes.remove(gone)
        // The toast said why; the dialog has nothing to add.
        if (!removed.current) return true
        if (holdsOpen) {
            draft?.discard()
            replace(parentOf(gone))
        } else {
            setSelected(next)
        }
        return true
    }

    // Names given to pasted pictures a moment ago, before the listing has them.
    const pasted = useRef(new Set<string>())
    useDrivePasteUpload({
        paneRef: root,
        enabled: canAdd && isFolder,
        isNameTaken: useCallback(
            (name: string) => {
                const at = joinPath(folder, name)
                return pasted.current.has(at) || nodeByPath.has(at)
            },
            [folder, nodeByPath],
        ),
        onFiles: useCallback(
            (files: DroppedFile[]) => {
                for (const file of files) pasted.current.add(joinPath(folder, file.relativePath))
                uploadInto(files, folder)
            },
            [folder, uploadInto],
        ),
    })

    const canRenameFolder = (node: DriveTreeNode) =>
        madeFolders.current.has(node.path) && !node.children.length && !node.itemCount

    // --- Verbs ------------------------------------------------------------------------------
    const rename = (at: string, folder: boolean) =>
        startRename(at, folder, isFolder ? "entry" : "title")
    const download = useDriveItemDownload(drive)
    const copyPath = useCopyDrivePath()
    const copyText = useCopyText()
    const {itemRows, entryRows} = useDriveMenuRows({
        open: (node) => openPath(node.path),
        download,
        copyPath,
        canChange,
        canRenameFolder,
        rename,
        remove: askDelete,
        retryUpload: uploads.retryUpload,
        removeUpload: uploads.dismissUpload,
    })

    const toggle = useCallback(
        (at: string) =>
            setExpanded((prev) => {
                const next = new Set(prev)
                if (!next.delete(at)) next.add(at)
                return next
            }),
        [],
    )
    const goUpOrLeave = useCallback(() => {
        if (searching || searchOpen) leaveSearch()
        else goUp()
    }, [searching, searchOpen, leaveSearch, goUp])
    const driveView = useMemo<DriveView>(
        () => ({
            touch,
            page,
            searching,
            sort,
            selected,
            naming: naming?.kind === "rename" && naming.place === "title" ? null : naming,
            drop,
            uploadOf: (at) => uploadByPath.get(at),
            retryUpload: uploads.retryUpload,
            removeUpload: uploads.dismissUpload,
            // What just arrived says when: "Just now".
            isTemporary: (at) => isTemporary(at) && !fresh.has(at),
            select: setSelected,
            open: (node) => {
                // An upload has no bytes to show yet.
                if (!uploadByPath.has(node.path)) openPath(node.path)
            },
            toggle,
            goUp: goUpOrLeave,
            openMenu: (at, point) => openMenu({kind: "entry", path: at, at: point}),
        }),
        [
            touch,
            page,
            searching,
            sort,
            selected,
            naming,
            drop,
            uploadByPath,
            uploads.retryUpload,
            uploads.dismissUpload,
            isTemporary,
            fresh,
            setSelected,
            openPath,
            toggle,
            goUpOrLeave,
            openMenu,
        ],
    )

    // The list gives the keyboard its place again after a move, and after a search.
    const searchRow = useRef<string | null>(null)
    const moved = useRef(false)
    useEffect(() => {
        if (!moved.current) {
            moved.current = true
            return
        }
        if (searching) return
        const active = document.activeElement
        // The page or the pane around the explorer takes the focus of a row that left.
        if (active && !active.contains(root.current) && !root.current?.contains(active)) return
        if (isFolder) focusEntry(searchRow.current ?? selected)
        else if (!isEditableTarget(active)) root.current?.focus({preventScroll: true})
        // Only a move: a click that selects must not pull the focus.
        searchRow.current = null
    }, [path, isFolder, searching])

    const leaveSearchTo = (at: string | null) => {
        leaveSearch()
        // The results leave first when there are some.
        if (searching) searchRow.current = at
        else focusEntry(at ?? selected)
    }
    const canComment = chrome.comment === "on"
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        // A menu or a dialog of the explorer is outside it in the page.
        if (event.defaultPrevented || !(event.target instanceof Node)) return
        if (!event.currentTarget.contains(event.target)) return
        if (event.target === root.current && isFolder && event.key === "ArrowDown") {
            event.preventDefault()
            return focusEntry(null)
        }
        const action = driveNavAction({
            key: event.key,
            code: event.code,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            editable: isEditableTarget(event.target),
        })
        if (!action) return
        const target = isFolder
            ? (focusedEntry(root.current)?.dataset.driveEntry ?? selectedNode?.path ?? null)
            : path
        // An upload has no file to rename or delete yet.
        const changeable =
            target !== null && target !== "" && !uploadByPath.has(target) && canChange(target)
        const handled = ((): boolean => {
            switch (action) {
                case "back":
                    return step(-1)
                case "forward":
                    return step(1)
                case "up":
                    if (!searching && !path) return false
                    goUpOrLeave()
                    return true
                case "close":
                    if (comments.enabled) comments.setEnabled(false)
                    else if (searching || searchOpen) leaveSearchTo(target)
                    else if (!isFolder) goUp()
                    else if (page && selected) setSelected(null)
                    else return false
                    return true
                case "search":
                    if (!isFolder) return false
                    if (page) searchField.current?.focus()
                    else setSearchOpen(true)
                    return true
                case "rename": {
                    if (!target || !changeable) return false
                    const node = nodeByPath.get(target)
                    if (node?.isFolder && !canRenameFolder(node)) return false
                    rename(target, node?.isFolder ?? false)
                    return true
                }
                case "delete":
                    if (!target || !changeable) return false
                    askDelete(target)
                    return true
                case "comment":
                    if (!canComment) return false
                    comments.setEnabled(!comments.enabled)
                    return true
            }
        })()
        if (!handled) return
        event.preventDefault()
        event.stopPropagation()
    }

    // --- What shows -------------------------------------------------------------------------
    const fetching = Boolean(drive.isFetching) || lazy.fetchingDirs.size > 0
    const {retried, retry} = useRetriedFailure(drive.retry, fetching)
    const rootLoaded = lazy.loadedDirs.has("")
    const hasEntries = tree.length > 0
    const driveFailed =
        !hasEntries &&
        ((drive.errored && drive.fileCount === 0) ||
            Boolean(drive.partialErrored) ||
            lazy.failedDirs.has("") ||
            retried?.kind === "drive")
    const driveLoading =
        !driveFailed && (drive.mount ? !rootLoaded : drive.isLoading) && !hasEntries
    const level = folder === "" ? "loaded" : folderNodes.length ? "loaded" : levelOf(folder)
    const levelFailed =
        level === "failed" ||
        (level === "loading" && retried?.kind === "folder" && retried.at === folder)

    const emptyReason: DriveEmptyReason = searching
        ? {kind: "search", query: deferredSearch}
        : folder === ""
          ? {kind: "volume", ofChat: scope === "session"}
          : {kind: "folder"}
    const failedLevels = [...lazy.failedDirs].filter((at) => at !== "" && at !== folder)
    const partial =
        !driveFailed && (failedLevels.length > 0 || drive.partialErrored)
            ? failedLevels.length === 1
                ? t("entityUi.driveBrowser.nameCouldNotLoad", {name: nameOf(failedLevels[0])})
                : t("entityUi.driveBrowser.someFilesCouldNotLoad")
            : retried?.kind === "partial"
              ? retried.text
              : null

    const body = ((): {state: string; node: ReactNode} => {
        if (driveFailed)
            return {
                state: "failed",
                node: (
                    <DriveBannerRow>
                        <LoadErrorBanner
                            text={t("entityUi.driveBrowser.couldNotLoadFiles")}
                            onRetry={() => retry({kind: "drive"})}
                            retrying={retried !== null}
                        />
                    </DriveBannerRow>
                ),
            }
        if (driveLoading)
            return {state: "loading", node: <DriveSkeleton view={view} page={page} touch={touch} />}
        if (searching && lazy.search.kind === "failed")
            return {
                state: "failed",
                node: (
                    <DriveBannerRow>
                        <LoadErrorBanner
                            text={t("entityUi.driveBrowser.couldNotSearch")}
                            onRetry={lazy.retrySearch}
                            retrying={lazy.search.retrying}
                        />
                    </DriveBannerRow>
                ),
            }
        if (searching && lazy.search.kind === "searching" && !nodes.length)
            return {
                state: "loading",
                node: <DriveSkeleton view={view} page={page} touch={touch} rows={4} />,
            }
        if (!searching && levelFailed)
            return {
                state: "failed",
                node: (
                    <DriveBannerRow>
                        <LoadErrorBanner
                            text={t("entityUi.driveBrowser.nameCouldNotLoad", {
                                name: nameOf(folder),
                            })}
                            onRetry={() => retry({kind: "folder", at: folder})}
                            retrying={retried !== null || lazy.fetchingDirs.has(folder)}
                        />
                    </DriveBannerRow>
                ),
            }
        if (!searching && level === "loading")
            return {state: "loading", node: <DriveSkeleton view={view} page={page} touch={touch} />}
        if (!nodes.length && naming?.kind !== "new")
            return {
                state: "empty",
                node: (
                    // At the top of the body, as every other state.
                    <div className="shrink-0 pt-2">
                        <DriveEmpty reason={emptyReason} canAdd={canAdd} />
                    </div>
                ),
            }
        const label = searching
            ? t("entityUi.driveBrowser.searchResults")
            : nameOf(folder) || t("entityUi.driveExplorer.allFiles")
        return {
            state: view,
            node:
                view === "grid" ? (
                    <DriveGrid label={label} nodes={nodes} drive={drive} />
                ) : (
                    <DriveList label={label} rows={rows} />
                ),
        }
    })()

    const fileAt = (at: string): DriveOpenFile => {
        const target = drive.resolveMount(at)
        const node = nodeByPath.get(at)
        const recent = drive.recents.find((file) => file.path === at)
        return {
            mount: target?.mount ?? null,
            path: target?.path ?? at,
            displayPath: at,
            size: node?.size ?? recent?.size ?? undefined,
            modifiedAt: node?.modifiedAt ?? recent?.touchedAt,
        }
    }
    const looked = page && isFolder ? selectedNode : undefined
    const quickLook = looked && !looked.isFolder && !uploadByPath.has(looked.path) ? looked : null

    const deletedCount = deleting?.isFolder ? (deleting.itemCount ?? deleting.children.length) : 0
    const options: DriveViewOptions = filters
    const depth = path ? ancestorPaths(path).length + 1 : 0
    const push = usePush({depth, path, searching: searching && search !== ""})
    const menuNode = menu?.kind === "entry" ? nodeByPath.get(menu.path) : undefined
    const onBlankMenu = (event: MouseEvent) => {
        if (touch || !isFolder || driveLoading || driveFailed || isEditableTarget(event.target))
            return
        event.preventDefault()
        if (canAdd || folder)
            openMenu({kind: "blank", at: {x: event.clientX, y: event.clientY, align: "start"}})
    }

    return (
        <div
            ref={root}
            data-pane-view={path ? "" : undefined}
            tabIndex={-1}
            className="relative flex h-full min-h-0 w-full min-w-0 flex-col outline-none"
            onKeyDown={onKeyDown}
        >
            {/* They run in every state, so the root loads while the skeleton shows. */}
            {lazy.subscribers}
            <DriveExplorerHeader
                path={path}
                isFolder={isFolder}
                rootLabel={rootLabel ?? t("entityUi.driveExplorer.allFiles")}
                parent={parent}
                onOpen={openPath}
                onBack={chrome.onBack ?? (path ? goUp : parent?.onOpen)}
                search={{
                    value: search,
                    open: searchOpen || (page && search !== ""),
                    fieldRef: searchField,
                    onChange: setSearch,
                    onOpen: () => setSearchOpen(true),
                    onLeave: () => leaveSearchTo(null),
                    onEnterResults: () => focusEntry(nodes[0]?.path ?? null),
                }}
                loading={driveLoading}
                failed={driveFailed}
                newMenu={
                    readOnly
                        ? null
                        : {
                              actions: newActions,
                              disabledReason:
                                  canAdd || driveLoading
                                      ? undefined
                                      : t("entityUi.driveBrowser.cannotAddHere"),
                          }
                }
                options={options}
                ids={driveIds}
                onCopyId={(id) =>
                    copyText(id.value, t("entityUi.driveExplorer.labelCopied", {label: id.label}))
                }
                chrome={chrome}
                fileMenu={isFolder ? [] : itemRows(path, null)}
                titleField={naming?.kind === "rename" && naming.path === path ? naming.field : null}
                onRenameTitle={canChange(path) ? () => rename(path, false) : undefined}
            />
            <input
                ref={filePicker}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                    const picked = [...(event.target.files ?? [])]
                    if (picked.length)
                        uploadInto(
                            picked.map((file) => ({file, relativePath: file.name})),
                            folder,
                        )
                    event.target.value = ""
                }}
            />
            {isFolder ? (
                <DriveViewProvider value={driveView}>
                    {/* The Quick Look column slides in from its right edge. */}
                    <div className="flex min-h-0 flex-1 overflow-hidden">
                        <div
                            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
                            onContextMenu={onBlankMenu}
                            onClick={(event) => {
                                // A click beside the entries lets go of the selection.
                                const entry =
                                    event.target instanceof Element &&
                                    event.target.closest("[data-drive-entry], button, input")
                                if (!entry) setSelected(null)
                            }}
                            {...(driveLoading || driveFailed
                                ? {}
                                : drop.containerDropProps(folder))}
                        >
                            {partial ? (
                                <DriveBannerRow>
                                    <LoadErrorBanner
                                        tone="warning"
                                        text={partial}
                                        onRetry={() => retry({kind: "partial", text: partial})}
                                        retrying={retried !== null}
                                    />
                                </DriveBannerRow>
                            ) : null}
                            <div
                                key={searching ? "search" : path}
                                className={cn("flex min-h-0 flex-1 flex-col", push)}
                            >
                                <BodySwap state={body.state}>{body.node}</BodySwap>
                            </div>
                            {drop.target === folder && drop.target !== null ? <DropFrame /> : null}
                            <span role="status" className="sr-only">
                                {searching && lazy.search.kind === "ready"
                                    ? t("entityUi.driveBrowser.files", {count: nodes.length})
                                    : ""}
                            </span>
                        </div>
                        {quickLook ? (
                            <DriveQuickLookColumn
                                file={fileAt(quickLook.path)}
                                onOpen={() => openPath(quickLook.path)}
                            />
                        ) : null}
                    </div>
                    {drop.target !== null && drop.count > 0 ? (
                        <DropChip count={drop.count} />
                    ) : null}
                </DriveViewProvider>
            ) : driveLoading && !resolved?.mount ? (
                // Which volume holds the file is not known yet.
                <LinesSkeleton />
            ) : (
                <DriveBodyChromeProvider onChange={setChrome}>
                    {/* Another file is another body: no editor, app or preview state is kept. */}
                    <div
                        key={fileKey}
                        // Text typed while its rename is written would go to the old name.
                        inert={moving === path}
                        className={cn("flex min-h-0 flex-1 flex-col", push)}
                    >
                        <DriveFileView
                            file={fileAt(path)}
                            access={readOnly || !canWriteAt(drive, folder) ? "read" : "edit"}
                            onNavigate={openPath}
                            linkExists={(at) => nodeByPath.has(at)}
                        />
                    </div>
                </DriveBodyChromeProvider>
            )}
            <DriveMenuAt
                at={menuOpen && menu && (menu.kind === "blank" || menuNode) ? menu.at : null}
                onClose={() => setMenuOpen(false)}
                onClosed={() => {
                    if (!deleteOpen && !naming) focusEntry(selected)
                }}
            >
                {menuNode ? (
                    <RowMenuItems items={entryRows(menuNode, uploadByPath.get(menuNode.path))} />
                ) : menu?.kind === "blank" ? (
                    <BlankSpaceRows
                        actions={canAdd ? newActions : null}
                        onCopyPath={folder ? () => copyPath(folder) : undefined}
                    />
                ) : null}
            </DriveMenuAt>
            <PaneConfirmDialog
                open={deleteOpen}
                onOpenChange={setDeleteOpen}
                tone="destructive"
                title={t("entityUi.driveBrowser.deleteTitle", {name: deleting?.name ?? ""})}
                description={
                    deletedCount
                        ? t("entityUi.driveBrowser.deleteFolderText", {
                              count: deletedCount,
                          })
                        : t("entityUi.driveBrowser.deleteFileText")
                }
                confirmLabel={t("entityUi.driveExplorer.delete")}
                busyLabel={t("entityUi.driveBrowser.deleting")}
                onConfirm={confirmDelete}
                onCloseAutoFocus={(event) => {
                    // Cancelled: the focus goes back to what asked.
                    if (!removed.current) return
                    removed.current = false
                    event.preventDefault()
                    focusEntry(selected)
                }}
            />
        </div>
    )
}

/** Another control has the focus now: not `before`, and not the page that gets it when a row leaves. */
const takenBy = (active: Element | null, before: Element | null) =>
    active !== before && active instanceof HTMLElement && active.tabIndex >= 0

/** The enter motion: from the right going in, from the left coming back, a fade in and out of a search. */
const usePush = (now: {depth: number; path: string; searching: boolean}): string => {
    const [last, setLast] = useState({...now, motion: ""})
    if (last.path !== now.path || last.searching !== now.searching) {
        const back = now.depth < last.depth
        const moved = last.path !== now.path
        setLast({
            ...now,
            motion: moved ? (back ? "ag-view-enter-back" : "ag-view-enter") : "ag-pane-swap",
        })
    }
    return last.motion
}

/** Fades when the body changes what it shows (a load that ends, List and Grid), not on a move. */
function BodySwap({state, children}: {state: string; children: ReactNode}) {
    const [last, setLast] = useState({state, swapped: false})
    if (last.state !== state) setLast({state, swapped: true})
    return (
        <div
            key={state}
            className={cn("flex min-h-0 flex-1 flex-col", last.swapped && "ag-pane-swap")}
        >
            {children}
        </div>
    )
}
