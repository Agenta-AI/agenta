import {useId, useRef, useState, type DragEvent, type ReactNode} from "react"

import {FileIcon, UploadSimpleIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {Spinner} from "../../primitives/spinner"

/** `title`, and a second line under it: what to do, what was read, or why not. */
export type DropZoneState =
    | {kind: "idle"; title: string; text: string}
    | {kind: "busy"; title: string}
    | {kind: "ready"; title: string; text: string}
    | {kind: "error"; title: string; text?: string}

export interface DropZoneProps {
    state: DropZoneState
    onFiles: (files: File[]) => void
    /** Takes a drop in place of `onFiles`: only the transfer can read a dropped folder. */
    onTransfer?: (transfer: DataTransfer) => void
    /** The line while files are over it ("Drop to upload"). */
    overLabel: string
    browseLabel: string
    accept?: string
    multiple?: boolean
    disabled?: boolean
}

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files")

const filesOf = (onFiles: (files: File[]) => void) => (transfer: DataTransfer) => {
    const files = Array.from(transfer.files)
    if (files.length > 0) onFiles(files)
}

/** Makes an element take files. Counts enters and leaves, so a move over a child does not end the hover. */
export function useFileDrop(onTransfer: (transfer: DataTransfer) => void, enabled: boolean) {
    const [over, setOver] = useState(false)
    const depth = useRef(0)
    const end = () => {
        depth.current = 0
        setOver(false)
    }
    return {
        over: over && enabled,
        handlers: {
            onDragEnter: (event: DragEvent) => {
                if (!enabled || !hasFiles(event)) return
                event.preventDefault()
                depth.current += 1
                setOver(true)
            },
            onDragOver: (event: DragEvent) => {
                if (enabled && hasFiles(event)) event.preventDefault()
            },
            onDragLeave: () => {
                depth.current = Math.max(0, depth.current - 1)
                if (depth.current === 0) setOver(false)
            },
            onDrop: (event: DragEvent) => {
                if (!enabled || !hasFiles(event)) return
                event.preventDefault()
                end()
                onTransfer(event.dataTransfer)
            },
        },
    }
}

/** A box for files. Every state has the same lines, so the form around it does not move. */
export function DropZone({
    state,
    onFiles,
    onTransfer,
    overLabel,
    browseLabel,
    accept,
    multiple,
    disabled = false,
}: DropZoneProps) {
    const inputRef = useRef<HTMLInputElement>(null)
    const lineId = useId()
    const off = disabled || state.kind === "busy"
    const {over, handlers} = useFileDrop(onTransfer ?? filesOf(onFiles), !off)
    const settled = state.kind === "ready" || state.kind === "error"
    return (
        <div
            data-slot="drop-zone"
            data-state={over ? "over" : state.kind}
            aria-busy={state.kind === "busy" || undefined}
            className={cn(
                "box-border flex min-h-36 min-w-0 flex-col items-center justify-center gap-2 rounded-lg border px-4 py-5 text-center transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
                over
                    ? "border-dashed border-ring bg-muted"
                    : settled
                      ? "border-solid border-border"
                      : "border-dashed border-border-strong",
                disabled && "opacity-50",
            )}
            {...handlers}
        >
            <span aria-hidden className="flex size-5 items-center justify-center [&_svg]:size-5">
                <StateIcon kind={over ? "idle" : state.kind} />
            </span>
            <span
                id={lineId}
                role={state.kind === "error" ? "alert" : "status"}
                className="flex max-w-full flex-col gap-1 break-words"
            >
                <span className="text-label text-foreground">{over ? overLabel : state.title}</span>
                <span
                    className={cn(
                        "min-h-4 text-meta",
                        state.kind === "error" ? "text-destructive" : "text-muted-foreground",
                        over && "invisible",
                    )}
                >
                    {"text" in state ? state.text : null}
                </span>
            </span>
            <Button
                variant="outline"
                size="sm"
                disabled={off}
                aria-describedby={lineId}
                // Hidden in place while files are over the box, which keeps its size.
                className={over ? "invisible" : undefined}
                onClick={() => inputRef.current?.click()}
            >
                {browseLabel}
            </Button>
            <input
                ref={inputRef}
                type="file"
                className="hidden"
                accept={accept}
                multiple={multiple}
                onChange={(event) => {
                    const files = Array.from(event.target.files ?? [])
                    // The same file can be picked again after an error.
                    event.target.value = ""
                    if (files.length > 0) onFiles(files)
                }}
            />
        </div>
    )
}

function StateIcon({kind}: {kind: DropZoneState["kind"]}) {
    switch (kind) {
        case "idle":
            return <UploadSimpleIcon className="text-muted-foreground" />
        case "busy":
            return <Spinner role="presentation" />
        case "ready":
            return <FileIcon className="text-muted-foreground" />
        case "error":
            return <WarningCircleIcon className="text-muted-foreground" />
    }
}

export interface DropOverlayProps {
    /** The line over the list while files are over it ("Drop files to add"). */
    label: string
    onFiles: (files: File[]) => void
    disabled?: boolean
    children: ReactNode
}

/** Lets a list take files: a cover with one line shows while they are over it. */
export function DropOverlay({label, onFiles, disabled = false, children}: DropOverlayProps) {
    const {over, handlers} = useFileDrop(filesOf(onFiles), !disabled)
    return (
        <div className="relative min-w-0" {...handlers}>
            {children}
            {over ? (
                <div className="ag-drop pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border border-dashed border-ring bg-muted text-label text-foreground">
                    {label}
                </div>
            ) : null}
        </div>
    )
}
