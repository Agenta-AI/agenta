import {type Ref, useState} from "react"

import {ancestorPaths, type DriveId, nameOf} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {DotsIcon, MagnifyingGlassIcon} from "@agenta/ui/icons"
import {
    isNarrowPane,
    type PaneCrumb,
    PaneHeaderAction,
    PaneIconButton,
    type PaneMenuItem,
    PaneMoreMenu,
    PaneViewHeader,
    usePaneLayout,
} from "@agenta/ui/pane"
import {cn, DropdownMenuItem} from "@agenta/ui/ui"
import {ChatCircleDotsIcon, CircleNotchIcon, FolderIcon} from "@phosphor-icons/react"

import type {DriveBodyChrome} from "../openFile"
import {usePreviewCommentMode} from "../previewCommentMode"

import {DriveFileTitle} from "./DriveFileTitle"
import {
    DriveMoreMenu,
    type DriveNewActions,
    DriveNewMenu,
    type DriveViewOptions,
} from "./DriveMenus"
import {DriveNameField, type DriveNameFieldProps} from "./DriveNameField"
import {DriveSearchField} from "./DriveSearchField"
import {DriveViewSheet} from "./DriveViewSheet"

export interface DriveSearchControl {
    value: string
    open: boolean
    fieldRef: Ref<HTMLInputElement>
    onChange: (value: string) => void
    onOpen: () => void
    onLeave: () => void
    onEnterResults: () => void
}

export interface DriveExplorerHeaderProps {
    path: string
    isFolder: boolean
    rootLabel: string
    /** The place above the root. */
    parent?: {label: string; onOpen: () => void}
    onOpen: (path: string) => void
    onBack?: () => void
    search: DriveSearchControl
    loading: boolean
    /** Nothing loaded: the tools are off. */
    failed: boolean
    /** Null: read only, so there is no New. */
    newMenu: {actions: DriveNewActions; disabledReason?: string} | null
    options: DriveViewOptions
    ids: readonly DriveId[]
    onCopyId: (id: DriveId) => void
    /** What the open file offers. */
    chrome: DriveBodyChrome
    fileMenu: readonly PaneMenuItem[]
    /** The open file is being renamed. */
    titleField: DriveNameFieldProps | null
    onRenameTitle?: () => void
}

/** The one header of the explorer: where it is, and what it can do there. */
export function DriveExplorerHeader(props: DriveExplorerHeaderProps) {
    const {isFolder, search} = props
    const layout = usePaneLayout()
    const searchTakesBar = isFolder && search.open && layout.kind === "phone"
    const crumbs = useCrumbs(props)
    return (
        <PaneViewHeader
            crumbs={
                searchTakesBar
                    ? [{key: "search", title: {kind: "node", node: <SearchField {...props} />}}]
                    : crumbs
            }
            width={layout.kind === "page" ? "fill" : "column"}
            onBack={search.open ? (searchTakesBar ? search.onLeave : undefined) : props.onBack}
            trailing={
                searchTakesBar ? null : isFolder ? (
                    <FolderTools {...props} />
                ) : (
                    <FileTools {...props} />
                )
            }
        />
    )
}

const useCrumbs = ({
    path,
    isFolder,
    rootLabel,
    parent,
    onOpen,
    search,
    loading,
    chrome,
    titleField,
    onRenameTitle,
}: DriveExplorerHeaderProps): PaneCrumb[] => {
    const t = useT(driveBrowserCatalog)
    const layout = usePaneLayout()
    const narrow = isNarrowPane(layout)
    const root: PaneCrumb = {
        key: "root",
        title: {kind: "text", text: rootLabel},
        onSelect: () => onOpen(""),
        icon: <FolderIcon aria-hidden />,
    }
    const above: PaneCrumb[] = parent
        ? [
              {
                  key: "parent",
                  title: {kind: "text", text: parent.label},
                  onSelect: parent.onOpen,
                  icon: <FolderIcon aria-hidden />,
              },
          ]
        : []
    // A search goes through the whole volume, so the path would mislead.
    if (search.open) return [root]
    if (!path) {
        if (loading && layout.kind !== "phone") return [{key: "root", title: {kind: "loading"}}]
        return [...above, root]
    }

    const name = nameOf(path)
    const levels = [
        root,
        ...ancestorPaths(path).map(
            (at): PaneCrumb => ({
                key: at,
                title: {kind: "text", text: nameOf(at)},
                onSelect: () => onOpen(at),
                icon: <FolderIcon aria-hidden />,
            }),
        ),
    ]
    const current = ((): PaneCrumb => {
        if (titleField)
            return {
                key: "field",
                title: {kind: "node", node: <DriveNameField {...titleField} place="title" />},
            }
        if (narrow)
            return {
                key: path,
                title: {
                    kind: "menu",
                    text: name,
                    isFile: !isFolder,
                    label: t("entityUi.driveBrowser.showPath", {name}),
                    children: levels.map(({key, title, onSelect, icon}) => (
                        <DropdownMenuItem key={key} onSelect={onSelect}>
                            {icon}
                            <span className="min-w-0 truncate">
                                {title.kind === "text" ? title.text : null}
                            </span>
                        </DropdownMenuItem>
                    )),
                },
            }
        if (isFolder) return {key: path, title: {kind: "text", text: name}}
        return {
            key: path,
            title: {
                kind: "node",
                node: (
                    <DriveFileTitle
                        name={name}
                        readOnlyReason={chrome.readOnlyReason}
                        onRename={onRenameTitle}
                    />
                ),
            },
        }
    })()
    // In a pane a file shows its name alone, and a thin pane has the path in the title's menu.
    if (narrow || (!isFolder && layout.kind === "docked")) return [current]
    return [...above, ...levels, current]
}

function SearchField({search, failed}: DriveExplorerHeaderProps) {
    const layout = usePaneLayout()
    const place = {
        phone: "w-full",
        // The kit's size in a thin pane too, where a field is 44px high.
        docked: "w-40 !min-h-0 [&_input]:!text-label",
        page: "mr-1 w-60",
    }[layout.kind]
    return (
        <DriveSearchField
            ref={search.fieldRef}
            value={search.value}
            onChange={search.onChange}
            onLeave={search.onLeave}
            onEnterResults={search.onEnterResults}
            disabled={failed}
            // The page's field is always there; the others open on a press.
            autoFocus={layout.kind !== "page"}
            // The field takes the title's place; the page's is always there.
            className={cn(place, layout.kind !== "page" && "ag-pane-swap")}
        />
    )
}

function FolderTools(props: DriveExplorerHeaderProps) {
    const {search, failed, newMenu, options, ids, onCopyId} = props
    const t = useT(driveBrowserCatalog, driveExplorerCatalog)
    const layout = usePaneLayout()
    const [sheetOpen, setSheetOpen] = useState(false)
    const offReason = failed ? t("entityUi.driveBrowser.filesDidNotLoad") : undefined
    const phone = layout.kind === "phone"
    return (
        <>
            {layout.kind === "page" || search.open ? (
                <SearchField {...props} />
            ) : (
                <PaneIconButton
                    label={t("entityUi.driveBrowser.searchFiles")}
                    disabledReason={offReason}
                    onClick={search.onOpen}
                >
                    <MagnifyingGlassIcon aria-hidden />
                </PaneIconButton>
            )}
            {newMenu ? (
                <DriveNewMenu
                    actions={newMenu.actions}
                    disabledReason={offReason ?? newMenu.disabledReason}
                />
            ) : null}
            {phone ? (
                <>
                    <PaneIconButton
                        label={t("entityUi.driveExplorer.viewOptions")}
                        aria-haspopup="dialog"
                        onClick={() => setSheetOpen(true)}
                    >
                        <DotsIcon aria-hidden />
                    </PaneIconButton>
                    <DriveViewSheet
                        open={sheetOpen}
                        onOpenChange={setSheetOpen}
                        options={options}
                    />
                </>
            ) : (
                <DriveMoreMenu
                    options={options}
                    ids={ids}
                    onCopyId={onCopyId}
                    disabledReason={offReason}
                />
            )}
        </>
    )
}

function FileTools({path, chrome, fileMenu}: DriveExplorerHeaderProps) {
    const t = useT(driveBrowserCatalog)
    const comments = usePreviewCommentMode()
    return (
        <>
            {chrome.saving ? (
                <span
                    role="status"
                    className="mr-1.5 flex items-center gap-1.5 text-meta text-muted-foreground"
                >
                    <CircleNotchIcon aria-hidden className="size-3 animate-spin" />
                    {t("entityUi.driveBrowser.saving")}
                </span>
            ) : null}
            {chrome.actions.map((action) => (
                <PaneHeaderAction key={action.key} action={action} />
            ))}
            {chrome.comment === "on" ? (
                <PaneIconButton
                    label={t("entityUi.driveBrowser.comment")}
                    shortcut={["⌥", "M"]}
                    pressed={comments.enabled}
                    onClick={() => comments.setEnabled(!comments.enabled)}
                >
                    <ChatCircleDotsIcon aria-hidden />
                </PaneIconButton>
            ) : null}
            <PaneMoreMenu
                sheetTitle={nameOf(path)}
                items={[
                    ...chrome.menu,
                    ...fileMenu.map((item, index) => (index ? item : {...item, startsGroup: true})),
                ]}
            />
        </>
    )
}
