import {createContext} from "react"

import {type Mount} from "@agenta/entities/session"

export interface DriveLinkItem {
    path: string
    isFolder: boolean
}

/** An item with the mount that holds it and its path inside that mount. */
export interface DriveTabItem extends DriveLinkItem {
    mount: Mount
    mountPath: string
}

export interface DriveLinks {
    /** "Copy link": the URL of this view at the item. */
    copyLink: (item: DriveLinkItem) => void
    /** "Open in new tab": the page of the drive that holds the item. Absent on a drive's own page. */
    openInNewTab?: (item: DriveTabItem) => void
}

/** The host's links for a drive item; null (no menu entries) where the URL does not mirror the drive. */
export const DriveLinkContext = createContext<DriveLinks | null>(null)
