import {formatLocale, useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {useIsTouch} from "@agenta/ui/hooks"
import {useIsPhone} from "@agenta/ui/phone"
import {cn} from "@agenta/ui/ui"
import {CircleNotch, FileImage, FileText, WarningCircle, X} from "@phosphor-icons/react"

import {formatBytes, isViewable, type AttachmentRejection} from "../assets/attachmentRules"
import {fileKindLabel, truncateFileName} from "../assets/fileName"
import type {StagedUpload as UploadFile} from "../model"

import {ComposerTip} from "./composer/ComposerTip"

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
    const noHover = useIsTouch()
    const phone = useIsPhone()
    const touch = noHover || phone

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
                // The meta's parts sit apart with a gap, not a dot, as the board draws them.
                const meta =
                    state === "uploading"
                        ? [t("chat.chatComposer.uploading"), formatPercent(percent)]
                        : state === "failed"
                          ? // A retryable failure reads "Upload failed" and Retry; a refusal says why.
                            [
                                !retryable && typeof f.error === "string"
                                    ? f.error
                                    : t("chat.chatComposer.uploadFailed"),
                            ]
                          : [fileKindLabel(f.name, type), formatBytes(file?.size ?? f.size ?? 0)]
                return (
                    <FileCard
                        key={f.uid}
                        name={f.name}
                        state={state}
                        percent={percent}
                        meta={meta}
                        isImage={isImageFile(f)}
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
                    meta={[rejection.reason]}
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
    isImage,
    touch,
    onRemove,
    onView,
    onRetry,
}: {
    name: string
    state: CardState
    percent: number
    meta: string[]
    isImage?: boolean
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
                    "pointer-events-none absolute inset-y-0 left-0 border-0 border-r border-solid border-foreground/14 bg-foreground/6 [transition:width_var(--duration-base)_linear,opacity_var(--duration-base)_var(--ease-out)] motion-reduce:transition-none",
                    uploading ? "opacity-100" : "opacity-0",
                )}
                style={{width: `${percent}%`}}
            />
            <Mark
                state={state}
                isImage={isImage}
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
    meta: string[]
    failed: boolean
    onRetry?: () => void
}) {
    const t = useT(chatChatComposerCatalog)
    const shown = truncateFileName(name, NAME_MAX)
    const extensionAt = shown.lastIndexOf(".")
    return (
        <>
            {/* The base gives way, so a wide name keeps its extension. */}
            <span className="flex max-w-full text-label font-medium text-foreground">
                <span className="min-w-0 truncate">
                    {extensionAt > 0 ? shown.slice(0, extensionAt) : shown}
                </span>
                {extensionAt > 0 ? (
                    <span className="max-w-1/2 shrink-0 truncate">{shown.slice(extensionAt)}</span>
                ) : null}
            </span>
            <span
                className={cn(
                    "flex min-w-0 items-center gap-2 text-meta tabular-nums",
                    failed ? "text-destructive" : "text-muted-foreground",
                )}
            >
                {meta.map((part, index) => (
                    <span key={index} className={index === 0 ? "truncate" : "shrink-0"}>
                        {part}
                    </span>
                ))}
                {onRetry ? (
                    <button
                        type="button"
                        onClick={onRetry}
                        // The board's 24px tap area around an 18px line.
                        className="relative cursor-pointer border-0 bg-transparent p-0 font-medium text-foreground underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-[3px] after:content-[''] focus-ring"
                    >
                        {t("chat.chatComposer.retry")}
                    </button>
                ) : null}
            </span>
        </>
    )
}

/** The 32px tile: the file's icon; on desktop it is also the remove button. */
function Mark({
    state,
    isImage,
    removable,
    removeLabel,
    onRemove,
}: {
    state: CardState
    /** An image keeps its own Mark, like any file: no thumbnail. */
    isImage?: boolean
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
        ) : isImage ? (
            <FileImage size={16} aria-hidden className="ag-pop" />
        ) : (
            <FileText size={16} aria-hidden className="ag-pop" />
        )
    const tile = cn(
        "relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md",
        failed ? "bg-secondary text-destructive" : "bg-muted text-muted-foreground",
    )
    if (!removable) return <span className={tile}>{face}</span>
    return (
        <ComposerTip title={removeLabel}>
            <button
                type="button"
                onClick={onRemove}
                aria-label={removeLabel}
                className={cn(tile, "group/mark cursor-pointer border-0 p-0 focus-ring")}
            >
                {face}
                {/* On hover the tile turns a step darker and the × replaces the icon. */}
                <span
                    aria-hidden
                    className="absolute inset-0 flex items-center justify-center bg-[color-mix(in_oklab,var(--foreground)_10%,var(--muted))] text-foreground opacity-0 transition-opacity duration-fast group-hover/mark:opacity-100 group-focus-visible/mark:opacity-100 motion-reduce:transition-none"
                >
                    <X className="size-3.5 scale-60 transition-transform duration-fast group-hover/mark:scale-100 group-focus-visible/mark:scale-100 motion-reduce:transition-none" />
                </span>
            </button>
        </ComposerTip>
    )
}

/** "62%" in the reader's own style ("62 %" in German). */
const formatPercent = (percent: number): string =>
    new Intl.NumberFormat(formatLocale() ?? "en-US", {style: "percent"}).format(percent / 100)

/** An image file, by its type or, before the type is known, its name. */
const isImageFile = (f: UploadFile): boolean => {
    const type = (f.originFileObj as File | undefined)?.type ?? f.type ?? ""
    return type.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|svg|heic|bmp)$/i.test(f.name)
}

export default ComposerAttachments
