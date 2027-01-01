import {useId, useRef, useState, type DragEvent, type ReactNode} from "react"

import {FileIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {UploadSimpleIcon} from "../../icons/centred-icons"
import {Button} from "../../primitives/button"
import {Spinner} from "../../primitives/spinner"

/** `title`, and a second line under it: what to do, what was read, or why not. */
export type DropZoneState =
    | {kind: "idle"; title: string; text: string}
    | {kind: "busy"; title: string; text: string}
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
    return (
        <div
            data-slot="drop-zone"
            data-state={over ? "over" : state.kind}
            aria-busy={state.kind === "busy" || undefined}
            className={cn(
                "box-border flex min-h-36.5 min-w-0 flex-col items-center justify-center gap-2 rounded-md border px-4 py-5 text-center transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
                over ? "border-dashed border-ring bg-muted" : "border-solid border-border",
                disabled && "opacity-50",
            )}
            {...handlers}
        >
            <StateIcon kind={over ? "idle" : state.kind} className="size-4" />
            <span
                id={lineId}
                role={state.kind === "error" ? "alert" : "status"}
                className="flex max-w-full flex-col gap-1 break-words"
            >
                <span className="text-label font-medium leading-5 text-foreground">
                    {over ? overLabel : state.title}
                </span>
                <span
                    className={cn(
                        "min-h-4 text-meta font-normal",
                        state.kind === "error" ? "text-destructive" : "text-muted-foreground",
                        over && "invisible",
                    )}
                >
                    {state.text}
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

const STATE_ICON: Record<DropZoneState["kind"], ReactNode> = {
    idle: <UploadSimpleIcon />,
    busy: <Spinner role="presentation" />,
    ready: <FileIcon />,
    error: <WarningCircleIcon />,
}

const StateIcon = ({kind, className}: {kind: DropZoneState["kind"]; className: string}) => (
    <span aria-hidden className={cn("flex text-muted-foreground [&_svg]:size-full", className)}>
        {STATE_ICON[kind]}
    </span>
)

export interface DropOverlayProps {
    /** The line over the list while files are over it ("Drop files to add"). */
    label: string
    onFiles: (files: File[]) => void
    disabled?: boolean
    children: ReactNode
}

/** Lets a list take files: a cover takes its place while they are over it, and the list keeps its room. */
export function DropOverlay({label, onFiles, disabled = false, children}: DropOverlayProps) {
    const {over, handlers} = useFileDrop(filesOf(onFiles), !disabled)
    return (
        <div className="relative min-w-0" {...handlers}>
            <div className={over ? "invisible" : undefined}>{children}</div>
            {over ? (
                <div className="ag-drop pointer-events-none absolute inset-x-0 top-0 z-10 box-border flex h-30 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-ring bg-muted text-meta font-medium text-foreground">
                    <StateIcon kind="idle" className="size-5" />
                    {label}
                </div>
            ) : null}
        </div>
    )
}
