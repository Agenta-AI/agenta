import {useMemo, useState, type ReactNode} from "react"

import {fileTypeChip, fileTypeLabel, humanSize} from "@agenta/entities/drive"
import {driveFileIcon, mediaViewerAtom, type MediaViewerItem} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import chatAttachmentStripCatalog from "@agenta/i18n/catalogs/chat.attachmentStrip"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {FileName, IconTile} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/ui"
import {WarningCircle} from "@phosphor-icons/react"
import {useSetAtom} from "jotai"

/** One file on a message. `src` is already resolved. */
export interface MessageFile {
    name: string
    mediaType: string
    src?: string
    size?: number
    /** Why it did not arrive. */
    error?: string
}

const MAX_CHIPS = 6

const CHIP =
    "box-border flex h-12 w-[220px] max-w-full min-w-0 items-center gap-3 rounded-lg border border-solid border-border bg-background py-0 pl-[7px] pr-3 text-left"

const ChipButton = ({
    label,
    onClick,
    children,
}: {
    label?: string
    onClick?: () => void
    children: ReactNode
}) => (
    <button
        type="button"
        aria-label={label}
        disabled={!onClick}
        onClick={onClick}
        className={cn(CHIP, "focus-ring cursor-pointer transition-colors hover:bg-accent")}
    >
        {children}
    </button>
)

type Preview = "loading" | "ready" | "failed"

const ChipBody = ({
    tile,
    name,
    detail,
    failed = false,
}: {
    tile: ReactNode
    name: ReactNode
    detail: ReactNode
    failed?: boolean
}) => (
    <>
        {tile}
        <span className="flex min-w-0 flex-1 flex-col">
            <span className="min-w-0 truncate text-label text-foreground">{name}</span>
            <span
                className={cn(
                    "min-w-0 truncate text-meta",
                    failed ? "text-destructive" : "text-muted-foreground",
                )}
            >
                {detail}
            </span>
        </span>
    </>
)

const AttachmentChip = ({file, onOpen}: {file: MessageFile; onOpen?: () => void}) => {
    const t = useT(chatTranscriptCatalog, chatAttachmentStripCatalog)
    const image = file.mediaType.startsWith("image/")
    const [loaded, setLoaded] = useState<{src: string; preview: Preview} | null>(null)
    const preview: Preview =
        image && file.src ? (loaded?.src === file.src ? loaded.preview : "loading") : "ready"
    const failed = Boolean(file.error) || preview === "failed" || !file.src
    const facts = [
        image ? fileTypeChip(file.name) : fileTypeLabel(file.name),
        file.size === undefined ? "" : humanSize(file.size),
    ]
    const detail = failed
        ? (file.error ?? t("chat.transcript.couldNotLoad"))
        : preview === "loading"
          ? t("chat.transcript.loading")
          : facts.filter(Boolean).map((fact) => (
                <span key={fact} className="mr-2">
                    {fact}
                </span>
            ))
    const settle = (next: Preview) => setLoaded({src: file.src ?? "", preview: next})
    const tile = failed ? (
        <IconTile size={32} className="text-destructive">
            <WarningCircle />
        </IconTile>
    ) : image ? (
        <span className="size-8 shrink-0 overflow-hidden rounded-md bg-secondary">
            {/* A cookie-authenticated URL; next/image cannot optimize it. */}
            <img
                src={file.src}
                alt=""
                draggable={false}
                loading="lazy"
                decoding="async"
                onLoad={() => settle("ready")}
                onError={() => settle("failed")}
                className={cn(
                    "size-full object-cover transition-opacity duration-[var(--duration-base)] motion-reduce:transition-none",
                    preview !== "ready" && "opacity-0",
                )}
            />
        </span>
    ) : (
        <IconTile size={32}>{driveFileIcon(file.name, 16, "text-current")}</IconTile>
    )
    const body = (
        <ChipBody
            tile={tile}
            name={<FileName name={file.name} />}
            detail={detail}
            failed={failed}
        />
    )
    return onOpen ? (
        <ChipButton label={t("chat.attachmentStrip.view", {name: file.name})} onClick={onOpen}>
            {body}
        </ChipButton>
    ) : (
        <div className={CHIP}>{body}</div>
    )
}

/** A message's files, over its words. A click opens the viewer, which pages through all of them. */
export const AttachmentChips = ({
    files,
    align,
}: {
    files: readonly MessageFile[]
    align: "start" | "end"
}) => {
    const t = useT(chatTranscriptCatalog)
    const openViewer = useSetAtom(mediaViewerAtom)
    const viewable = useMemo(
        () =>
            files.flatMap((file, at) =>
                file.src && !file.error ? [{...file, at, url: file.src}] : [],
            ),
        [files],
    )
    const openAt = (at: number) => {
        const index = viewable.findIndex((file) => file.at >= at)
        if (index < 0) return undefined
        return () =>
            openViewer({
                index,
                items: viewable.map(
                    (file): MediaViewerItem => ({
                        key: `${file.at}:${file.url}`,
                        name: file.name,
                        mediaType: file.mediaType,
                        size: file.size,
                        source: {kind: "url", url: file.url},
                    }),
                ),
            })
    }
    if (!files.length) return null
    const shown = files.length > MAX_CHIPS ? files.slice(0, MAX_CHIPS - 1) : files
    const hidden = files.length - shown.length
    return (
        <div
            className={cn(
                "flex max-w-116 flex-wrap gap-2",
                align === "end" ? "justify-end self-end" : "justify-start",
            )}
        >
            {shown.map((file, at) => (
                <AttachmentChip
                    key={`${at}:${file.src ?? file.name}`}
                    file={file}
                    onOpen={file.src && !file.error ? openAt(at) : undefined}
                />
            ))}
            {hidden ? (
                <ChipButton onClick={openAt(shown.length)}>
                    <ChipBody
                        tile={
                            <IconTile
                                size={32}
                                className="pb-[0.5px] in-data-[phone-scale]:text-(length:--text-meta)"
                            >
                                +{hidden}
                            </IconTile>
                        }
                        name={t("chat.transcript.moreAttachments", {count: hidden})}
                        detail={t("chat.transcript.viewAll")}
                    />
                </ChipButton>
            ) : null}
        </div>
    )
}
