import {useId, useRef, useState, type DragEvent, type ReactNode} from "react"

import {CheckCircleIcon, UploadSimpleIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {Spinner} from "../../primitives/spinner"

export type DropZoneState =
    | {kind: "idle"}
    /** `text` names what is read ("Reading triage.zip"). */
    | {kind: "busy"; text: string}
    | {kind: "ready"; text: string}
    | {kind: "error"; text: string}

export interface DropZoneProps {
    state: DropZoneState
    onFiles: (files: File[]) => void
    /** Takes a drop in place of `onFiles`: only the transfer can read a dropped folder. */
    onTransfer?: (transfer: DataTransfer) => void
    /** The idle line ("Drop a .zip or a SKILL.md"). */
    title: string
    hint?: string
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

/** A dashed box for files. Every state has one size, so the form around it does not move. */
export function DropZone({
    state,
    onFiles,
    onTransfer,
    title,
    hint,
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
    const line = over ? overLabel : state.kind === "idle" ? title : state.text
    return (
        <div
            data-slot="drop-zone"
            data-state={over ? "over" : state.kind}
            aria-busy={state.kind === "busy" || undefined}
            className={cn(
                "box-border flex min-h-36 min-w-0 flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-5 text-center transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
                over ? "border-ring bg-muted" : "border-border-strong",
                state.kind === "error" && !over && "border-destructive",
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
                className={cn(
                    "max-w-full break-words text-label",
                    state.kind === "error" && !over ? "text-destructive" : "text-foreground",
                )}
            >
                {line}
            </span>
            {hint ? <span className="text-meta text-muted-foreground">{hint}</span> : null}
            <Button
                variant="outline"
                size="sm"
                disabled={off}
                aria-describedby={lineId}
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
            return <CheckCircleIcon className="text-success" />
        case "error":
            return <WarningCircleIcon className="text-destructive" />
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
