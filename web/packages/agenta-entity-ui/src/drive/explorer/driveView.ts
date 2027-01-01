/** What the list and the grid share of the explorer: one object, so an entry takes no prop chain. */
import {createContext, useContext} from "react"

import type {DriveDrop, DriveSort, DriveTreeNode, MountUploadItem} from "@agenta/entities/drive"

import type {DriveNameFieldProps} from "./DriveNameField"

/** Where a menu opens: the pointer, or an edge of what was pressed. */
export interface DriveMenuPoint {
    x: number
    y: number
    align: "start" | "end"
}

/** Where a rename started: on the entry, or on the title of the open file. */
export type RenamePlace = "entry" | "title"

/** The one name field that is open. */
export type DriveNaming =
    /** An entry that does not exist yet, drawn first in the open folder. */
    | {kind: "new"; item: "folder" | "file"; field: DriveNameFieldProps}
    | {kind: "rename"; path: string; place: RenamePlace; field: DriveNameFieldProps}

export interface DriveView {
    /** A phone: one tap opens, rows are 44px. */
    touch: boolean
    /** Full page: columns, carets and Quick Look. */
    page: boolean
    /** Results of the whole volume: each says its folder. */
    searching: boolean
    sort: DriveSort
    /** A click chose it. */
    selected: string | null
    naming: DriveNaming | null
    drop: DriveDrop
    uploadOf: (path: string) => MountUploadItem | undefined
    retryUpload: (id: string) => void
    removeUpload: (id: string) => void
    isTemporary: (path: string) => boolean
    select: (path: string) => void
    open: (node: DriveTreeNode) => void
    /** A caret at full page. */
    toggle: (path: string) => void
    goUp: () => void
    openMenu: (path: string, at: DriveMenuPoint) => void
}

const DriveViewContext = createContext<DriveView | null>(null)
export const DriveViewProvider = DriveViewContext.Provider

export const useDriveView = (): DriveView => {
    const view = useContext(DriveViewContext)
    if (!view) throw new Error("A drive entry needs a DriveViewProvider")
    return view
}
