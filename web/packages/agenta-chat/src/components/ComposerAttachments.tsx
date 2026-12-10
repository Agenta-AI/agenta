import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {SimpleTooltip} from "@agenta/ui/composed"
import {useIsTouch} from "@agenta/ui/hooks"
import {cn} from "@agenta/ui/ui"
import {CircleNotch, FileText, WarningCircle, X} from "@phosphor-icons/react"

import {formatBytes, isViewable, type AttachmentRejection} from "../assets/attachmentRules"
import {fileKindLabel, truncateFileName} from "../assets/fileName"
import type {StagedUpload as UploadFile} from "../model"

/** The longest base name a card shows before "…" and the extension. */
const NAME_MAX = 21

interface ComposerAttachmentsProps {
    files: UploadFile[]
    /** Files the composer would not take: drawn as failed cards. */
    rejections: AttachmentRejection[]
    onRemove: (uid: string) => void
    onDismissRejection: (index: number) => void
    /** Open a viewable file in the host's viewer. */
    onView?: (uid: string) => void
    onRetry?: (uid: string) => void
    canRetry?: (uid: string) => boolean
}

type CardState = "uploading" | "done" | "failed"

/** The staged files as one row of 48px cards that scrolls sideways and never wraps. */
const ComposerAttachments = ({
    files,
    rejections,
    onRemove,
    onDismissRejection,
    onView,
    onRetry,
    canRetry,
}: ComposerAttachmentsProps) => {
    const t = useT(chatChatComposerCatalog)
    const touch = useIsTouch()
    const previews = useImagePreviews(files)

    if (files.length === 0 && rejections.length === 0) return null

    return (
        <div className="flex gap-2 overflow-x-auto px-2 pt-2 [scrollbar-width:none]">
            {files.map((f) => {
                const file = f.originFileObj as File | undefined
                const type = file?.type || ""
                const state: CardState =
                    f.status === "error"
                        ? "failed"
                        : f.status === "uploading"
                          ? "uploading"
                          : "done"
                const retryable = state === "failed" && !!onRetry && (canRetry?.(f.uid) ?? true)
                const percent = Math.round(f.percent ?? 0)
                const meta =
                    state === "uploading"
                        ? t("chat.chatComposer.uploading", {percent})
                        : state === "failed"
                          ? // A retryable failure reads "Upload failed · Retry"; a refusal says why.
                            !retryable && typeof f.error === "string"
                              ? f.error
                              : t("chat.chatComposer.uploadFailed")
                          : `${fileKindLabel(f.name, type)} · ${formatBytes(file?.size ?? f.size ?? 0)}`
                return (
                    <FileCard
                        key={f.uid}
                        name={f.name}
                        state={state}
                        percent={percent}
                        meta={meta}
                        image={previews[f.uid]}
                        touch={touch}
                        onRemove={() => onRemove(f.uid)}
                        // A failed card is not openable: its text holds Retry instead.
                        onView={
                            onView && state !== "failed" && isViewable(type)
                                ? () => onView(f.uid)
                                : undefined
                        }
                        onRetry={retryable ? () => onRetry?.(f.uid) : undefined}
                    />
                )
            })}
            {rejections.map((rejection, index) => (
                <FileCard
                    key={`rejected-${index}-${rejection.name}`}
                    name={rejection.name}
                    state="failed"
                    percent={0}
                    meta={rejection.reason}
                    touch={touch}
                    onRemove={() => onDismissRejection(index)}
                />
            ))}
        </div>
    )
}

function FileCard({
    name,
    state,
    percent,
    meta,
    image,
    touch,
    onRemove,
    onView,
    onRetry,
}: {
    name: string
    state: CardState
    percent: number
    meta: string
    image?: string
    touch: boolean
    onRemove: () => void
    onView?: () => void
    onRetry?: () => void
}) {
    const t = useT(chatChatComposerCatalog)
    const removeLabel = t("chat.chatComposer.removeFile", {name})
    const failed = state === "failed"
    const uploading = state === "uploading"
    return (
        <div
            title={name}
            className={cn(
                // A failed file keeps the neutral edge: its one red signal is the line under the name.
                "ag-enter group/card relative flex h-12 max-w-62 shrink-0 items-center gap-2 overflow-hidden rounded-lg border border-solid border-border bg-background pl-2",
                touch ? "pr-1" : "pr-3",
            )}
        >
            {/* The upload fill: grows with the percent, a 1px edge at its front, fades when done. */}
            <span
                role={uploading ? "progressbar" : undefined}
                aria-label={uploading ? name : undefined}
                aria-valuenow={uploading ? percent : undefined}
                aria-valuemin={uploading ? 0 : undefined}
                aria-valuemax={uploading ? 100 : undefined}
                aria-hidden={uploading ? undefined : true}
                className={cn(
                    // Width moves linearly: an ease per progress event made the bar surge and stall each time.
                    "pointer-events-none absolute inset-y-0 left-0 border-0 border-r border-solid border-foreground/14 bg-linear-to-r from-foreground/5 to-foreground/7 [transition:width_var(--duration-base)_linear,opacity_var(--duration-base)_var(--ease-out)] motion-reduce:transition-none",
                    uploading ? "opacity-100" : "opacity-0",
                )}
                style={{width: `${percent}%`}}
            />
            <Mark
                state={state}
                image={image}
                removable={!touch}
                removeLabel={removeLabel}
                onRemove={onRemove}
            />
            {onView ? (
                <button
                    type="button"
                    onClick={onView}
                    className="relative flex min-w-0 flex-1 cursor-pointer flex-col items-start border-0 bg-transparent p-0 text-left focus-ring"
                >
                    <CardText name={name} meta={meta} failed={failed} />
                </button>
            ) : (
                <span className="relative flex min-w-0 flex-1 flex-col">
                    <CardText name={name} meta={meta} failed={failed} onRetry={onRetry} />
                </span>
            )}
            {touch ? (
                <button
                    type="button"
                    onClick={onRemove}
                    aria-label={removeLabel}
                    className="relative flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground after:absolute after:-inset-3 after:content-['']"
                >
                    <X size={12} aria-hidden />
                </button>
            ) : null}
        </div>
    )
}

function CardText({
    name,
    meta,
    failed,
    onRetry,
}: {
    name: string
    meta: string
    failed: boolean
    onRetry?: () => void
}) {
    const t = useT(chatChatComposerCatalog)
    return (
        <>
            <span className="max-w-full truncate text-label font-medium text-foreground">
                {truncateFileName(name, NAME_MAX)}
            </span>
            <span
                className={cn(
                    "flex items-center gap-1.5 text-meta tabular-nums",
                    failed ? "text-destructive" : "text-muted-foreground",
                )}
            >
                <span className="truncate">{meta}</span>
                {onRetry ? <span aria-hidden>·</span> : null}
                {onRetry ? (
                    <button
                        type="button"
                        onClick={onRetry}
                        className="cursor-pointer border-0 bg-transparent p-0 font-medium text-foreground underline underline-offset-2 focus-ring"
                    >
                        {t("chat.chatComposer.retry")}
                    </button>
                ) : null}
            </span>
        </>
    )
}

/** The 32px tile: the file's icon or image; on desktop it is also the remove button. */
function Mark({
    state,
    image,
    removable,
    removeLabel,
    onRemove,
}: {
    state: CardState
    image?: string
    removable: boolean
    removeLabel: string
    onRemove: () => void
}) {
    const failed = state === "failed"
    const face =
        state === "uploading" ? (
            <CircleNotch
                size={16}
                aria-hidden
                className="animate-[spin_0.8s_linear_infinite] motion-reduce:animate-none"
            />
        ) : failed ? (
            <WarningCircle size={16} aria-hidden className="ag-pop" />
        ) : image ? (
            <img
                src={image}
                alt=""
                className="ag-sharpen absolute inset-0 size-full object-cover"
            />
        ) : (
            <FileText size={16} aria-hidden className="ag-pop" />
        )
    const tile = cn(
        "relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md",
        failed ? "bg-secondary text-destructive" : "bg-muted text-muted-foreground",
    )
    if (!removable) return <span className={tile}>{face}</span>
    return (
        <SimpleTooltip title={removeLabel}>
            <button
                type="button"
                onClick={onRemove}
                aria-label={removeLabel}
                className={cn(tile, "group/mark cursor-pointer border-0 p-0 focus-ring")}
            >
                {face}
                {/* Opaque on a document tile, so the × replaces the icon; a scrim on an image. */}
                <span
                    aria-hidden
                    className={cn(
                        "absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-fast group-hover/mark:opacity-100 group-focus-visible/mark:opacity-100 motion-reduce:transition-none",
                        image
                            ? "bg-foreground/55 text-background"
                            : "bg-[color-mix(in_oklab,var(--foreground)_10%,var(--muted))] text-foreground",
                    )}
                >
                    <X className="size-3.5 scale-60 transition-transform duration-fast group-hover/mark:scale-100 group-focus-visible/mark:scale-100 motion-reduce:transition-none" />
                </span>
            </button>
        </SimpleTooltip>
    )
}

/** Object URLs for image thumbnails, minted once per row and released when the row goes. */
function useImagePreviews(files: UploadFile[]): Record<string, string> {
    const [previews, setPreviews] = useState<Record<string, string>>({})
    const urlsRef = useRef(new Map<string, {file: File; url: string}>())
    useEffect(() => {
        const urls = urlsRef.current
        const live = new Set<string>()
        let changed = false
        files.forEach((f) => {
            const file = f.originFileObj as File | undefined
            if (!file || !file.type.startsWith("image/")) return
            live.add(f.uid)
            const existing = urls.get(f.uid)
            if (existing?.file === file) return
            if (existing) URL.revokeObjectURL(existing.url)
            urls.set(f.uid, {file, url: URL.createObjectURL(file)})
            changed = true
        })
        for (const [uid, entry] of urls) {
            if (live.has(uid)) continue
            URL.revokeObjectURL(entry.url)
            urls.delete(uid)
            changed = true
        }
        if (changed) setPreviews(Object.fromEntries([...urls].map(([uid, e]) => [uid, e.url])))
    }, [files])
    useEffect(() => {
        const urls = urlsRef.current
        return () => {
            urls.forEach((entry) => URL.revokeObjectURL(entry.url))
            urls.clear()
        }
    }, [])
    return previews
}

export default ComposerAttachments
