import {createContext, useContext} from "react"

import dynamic from "next/dynamic"

import type {DriveExplorerProps} from "./DriveExplorer"
import {DriveExplorerFallback} from "./explorer/DriveExplorerFallback"

const LeaveContext = createContext<(() => void) | undefined>(undefined)
const Fallback = () => <DriveExplorerFallback onBack={useContext(LeaveContext)} />

// The renderers and the editors load on the first open.
const Explorer = dynamic(() => import("./DriveExplorer").then((m) => m.DriveExplorer), {
    ssr: false,
    loading: () => <Fallback />,
})

/** The explorer, loaded on first use; its skeleton already has the way out. */
export const LazyDriveExplorer = (props: DriveExplorerProps) => (
    <LeaveContext.Provider value={props.parent?.onOpen}>
        <Explorer {...props} />
    </LeaveContext.Provider>
)
