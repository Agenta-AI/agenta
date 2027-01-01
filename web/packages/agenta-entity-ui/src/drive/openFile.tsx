/**
 * The contract between the explorer's one header and the file open under it. The body says what it
 * offers; the explorer draws it with the file's own verbs (Download, Copy path, Rename, Delete).
 */
import {createContext, type ReactNode, useContext, useLayoutEffect} from "react"

import {type Mount} from "@agenta/entities/session"
import type {PaneAction, PaneMenuItem} from "@agenta/ui/pane"

/** One file, as the explorer resolved it. */
export interface DriveOpenFile {
    mount: Mount | null
    /** Mount-relative: what the bytes are read by. */
    path: string
    /** Presented path (`agent-files/…`): what the person sees and what links resolve against. */
    displayPath: string
    size?: number
    /** Epoch ms. */
    modifiedAt?: number
}

/** "read": a phone, a read drive, or no permission. */
export type DriveFileAccess = "edit" | "read"

/** What every body of an open file takes. */
export interface DriveFileBodyProps {
    file: DriveOpenFile
    access: DriveFileAccess
    /** Opens another presented path (a link in the file, an app's navigation). */
    onNavigate: (path: string) => void
    /** Is this presented path in the tree already loaded? Picks between a link's readings. */
    linkExists?: (path: string) => boolean
}

/** Unsaved text the explorer must write or drop before a rename, a delete or a leave. */
export interface DriveDraftHandle {
    flush: () => Promise<boolean>
    discard: () => void
}

export interface DriveBodyChrome {
    /** Icons before Comment and More, in reading order (Reload, zoom, the app's access). */
    actions: readonly PaneAction[]
    /** Rows above the file's own rows in More (View code, File access…). */
    menu: readonly PaneMenuItem[]
    /** "off": the body takes no comment now (it did not load, or its kind takes none). */
    comment: "on" | "off"
    /** A save runs: a spinner and "Saving…" before the icons. */
    saving: boolean
    /** Steps back inside the body first (an app's page). Null: Back leaves the file. */
    onBack: (() => void) | null
    /** Why the file cannot be edited, as the title's tooltip ("Too large to edit"). */
    readOnlyReason: string | null
    draft: DriveDraftHandle | null
}

export const PLAIN_CHROME: DriveBodyChrome = {
    actions: [],
    menu: [],
    comment: "off",
    saving: false,
    onBack: null,
    readOnlyReason: null,
    draft: null,
}

const ChromeContext = createContext<((chrome: DriveBodyChrome) => void) | null>(null)

export const DriveBodyChromeProvider = ({
    onChange,
    children,
}: {
    onChange: (chrome: DriveBodyChrome) => void
    children: ReactNode
}) => <ChromeContext.Provider value={onChange}>{children}</ChromeContext.Provider>

/** Called by the ONE body on screen. `chrome` must be memoized: a new object draws the header again. */
export const useDriveBodyChrome = (chrome: DriveBodyChrome) => {
    const publish = useContext(ChromeContext)
    useLayoutEffect(() => publish?.(chrome), [publish, chrome])
    useLayoutEffect(() => () => publish?.(PLAIN_CHROME), [publish])
}
