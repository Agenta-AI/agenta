import {useCallback, useEffect, useRef, useState} from "react"

import {type DroppedFile, readDroppedFiles} from "./dropEntries"

/**
 * Drag-and-drop upload of the drive's list and grid: marks where a drop lands, opens a folder held
 * under the cursor, and uploads on drop, into that folder or the open one for blank space.
 *
 * Every drop reads its files through {@link readDroppedFiles}, which walks dropped directories into
 * their contents; each file carries the path it should keep under the destination folder.
 */

const SPRING_MS = 700

const anyFolder = () => true

export const isFileDrag = (e: React.DragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes("Files")

type DropHandlers = Pick<
    React.HTMLAttributes<HTMLElement>,
    "onDragEnter" | "onDragOver" | "onDragLeave" | "onDrop"
>

export interface DriveDrop {
    /** The folder a drop lands in now (the open one over blank space), or null. */
    target: string | null
    /** Files in the drag; 0 until the browser tells. */
    count: number
    /** Handlers for a folder row or tile: held over it opens it, a drop uploads into it. */
    folderDropProps: (path: string) => DropHandlers
    /** Handlers for the view around the entries: a drop uploads into the open folder. */
    containerDropProps: (openFolder: string) => DropHandlers
}

export function useDriveDrop({
    enabled = true,
    canDropAt = anyFolder,
    onUpload,
    onNavigate,
}: {
    /** False leaves the hook mounted but inert — no window listeners, nothing to hover. */
    enabled?: boolean
    /** A folder that refuses a drop (a read drive) is not highlighted and does not accept the drag. */
    canDropAt?: (folder: string) => boolean
    onUpload: (files: DroppedFile[], folder: string) => void
    onNavigate: (folder: string) => void
}): DriveDrop {
    const [target, setTarget] = useState<string | null>(null)
    const [count, setCount] = useState(0)

    const spring = useRef<{path: string; timer: number} | null>(null)
    const clearSpring = useCallback(() => {
        if (spring.current) window.clearTimeout(spring.current.timer)
        spring.current = null
    }, [])
    const end = useCallback(() => {
        setTarget(null)
        clearSpring()
    }, [clearSpring])
    // A drag that ends anywhere else, or leaves the window, leaves no target behind.
    useEffect(() => {
        if (!enabled) return
        const onLeave = (e: DragEvent) => {
            if (!e.relatedTarget) end()
        }
        window.addEventListener("dragleave", onLeave)
        window.addEventListener("drop", end)
        window.addEventListener("dragend", end)
        return () => {
            window.removeEventListener("dragleave", onLeave)
            window.removeEventListener("drop", end)
            window.removeEventListener("dragend", end)
            clearSpring()
        }
    }, [enabled, end, clearSpring])

    const enter = useCallback(
        (e: React.DragEvent, folder: string) => {
            setCount(Array.from(e.dataTransfer.items).filter((it) => it.kind === "file").length)
            if (canDropAt(folder)) {
                e.preventDefault()
                setTarget(folder)
            } else setTarget(null)
        },
        [canDropAt],
    )
    const dropOn = useCallback(
        (e: React.DragEvent, folder: string) => {
            e.preventDefault()
            e.stopPropagation()
            end()
            void readDroppedFiles(e.dataTransfer).then((files) => {
                if (files.length) onUpload(files, folder)
            })
        },
        [end, onUpload],
    )

    const folderDropProps = useCallback(
        (path: string): DropHandlers =>
            enabled
                ? {
                      // A folder that refuses the drop still opens, so a drag can pass through it.
                      onDragEnter: (e) => {
                          if (!isFileDrag(e)) return
                          e.stopPropagation()
                          enter(e, path)
                          if (spring.current?.path === path) return
                          clearSpring()
                          const timer = window.setTimeout(() => {
                              end()
                              onNavigate(path)
                          }, SPRING_MS)
                          spring.current = {path, timer}
                      },
                      // Without preventDefault the browser refuses the drop here.
                      onDragOver: (e) => {
                          if (!isFileDrag(e)) return
                          e.stopPropagation()
                          if (canDropAt(path)) e.preventDefault()
                      },
                      onDrop: (e) => {
                          if (isFileDrag(e) && canDropAt(path)) dropOn(e, path)
                      },
                  }
                : {},
        [enabled, canDropAt, enter, dropOn, end, onNavigate, clearSpring],
    )

    const containerDropProps = useCallback(
        (openFolder: string): DropHandlers =>
            enabled
                ? {
                      onDragEnter: (e) => {
                          if (!isFileDrag(e)) return
                          clearSpring()
                          enter(e, openFolder)
                      },
                      onDragOver: (e) => {
                          if (isFileDrag(e) && canDropAt(openFolder)) e.preventDefault()
                      },
                      onDragLeave: (e) => {
                          const to = e.relatedTarget
                          if (!(to instanceof Node) || !e.currentTarget.contains(to)) end()
                      },
                      onDrop: (e) => {
                          if (isFileDrag(e) && canDropAt(openFolder)) dropOn(e, openFolder)
                      },
                  }
                : {},
        [enabled, canDropAt, enter, dropOn, end, clearSpring],
    )

    return {target, count, folderDropProps, containerDropProps}
}
