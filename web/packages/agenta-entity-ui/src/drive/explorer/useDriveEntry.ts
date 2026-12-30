import type {KeyboardEvent, MouseEvent} from "react"

import type {DriveTreeNode, MountUploadState} from "@agenta/entities/drive"
import {isHiddenPath} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"

import {itemsText, modifiedText, sizeText} from "../driveFormat"

import {type DriveMenuPoint, useDriveView} from "./driveView"

/** What an entry says beside or under its name. */
export type DriveEntryMeta =
    | {kind: "text"; text: string}
    | {kind: "temporary"}
    | {kind: "upload"; id: string; state: Exclude<MountUploadState, {kind: "done"}>}

const pointUnder = (element: HTMLElement): DriveMenuPoint => {
    const {right, bottom} = element.getBoundingClientRect()
    return {x: right, y: bottom, align: "end"}
}

/** The behavior of one entry, the same for a row and a tile. */
export function useDriveEntry(node: DriveTreeNode, tabbable: boolean) {
    const view = useDriveView()
    const t = useT(driveBrowserCatalog)
    const {path, isFolder} = node
    const upload = view.uploadOf(path)
    const selected = view.selected === path
    const dropTarget = isFolder && view.drop.target === path
    const naming =
        view.naming?.kind === "rename" && view.naming.path === path ? view.naming.field : null

    const meta = ((): DriveEntryMeta => {
        if (upload && upload.state.kind !== "done")
            return {kind: "upload", id: upload.id, state: upload.state}
        if (upload) return {kind: "text", text: t("entityUi.driveBrowser.justNow")}
        if (isFolder) {
            const count = node.itemCount ?? (node.children.length || null)
            return {kind: "text", text: count === null ? "" : itemsText(count)}
        }
        if (view.sort.key === "size") return {kind: "text", text: sizeText(node.size ?? 0)}
        if (view.isTemporary(path)) return {kind: "temporary"}
        return {kind: "text", text: node.modifiedAt ? modifiedText(node.modifiedAt) : ""}
    })()

    const openMenu = (at: DriveMenuPoint) => {
        if (naming) return
        view.select(path)
        view.openMenu(path, at)
    }
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        // A button in the entry keeps its own keys.
        if (event.target !== event.currentTarget) return
        const menuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)
        if (menuKey) openMenu(pointUnder(event.currentTarget))
        else if (event.metaKey || event.ctrlKey || event.altKey) return
        else if (event.key === "Enter") view.open(node)
        else if (event.key === " ") view.select(path)
        else return
        event.preventDefault()
    }
    return {
        view,
        meta,
        selected,
        dropTarget,
        naming,
        dimmed: isHiddenPath(path),
        /** The ··· that a hover shows; the keyboard has Shift+F10. */
        onMore: (event: MouseEvent<HTMLButtonElement>) => {
            event.stopPropagation()
            openMenu(pointUnder(event.currentTarget))
        },
        entryProps: {
            role: "row",
            "aria-selected": selected,
            "data-drive-entry": path,
            tabIndex: tabbable && !naming ? 0 : -1,
            onKeyDown,
            onClick: () => {
                if (naming) return
                if (view.touch) view.open(node)
                else view.select(path)
            },
            onDoubleClick: () => {
                if (!view.touch && !naming) view.open(node)
            },
            onContextMenu: (event: MouseEvent<HTMLElement>) => {
                event.preventDefault()
                event.stopPropagation()
                openMenu({x: event.clientX, y: event.clientY, align: "start"})
            },
            ...(isFolder ? view.drop.folderDropProps(path) : {}),
        },
    } as const
}
