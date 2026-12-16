import {memo, useMemo, useState, type ReactNode} from "react"

import {fileTypeLabel, humanSize, mountFileThumbnailQueryFamily} from "@agenta/entities/drive"
import {mountFileContentQueryFamily, sessionMountsQueryFamily} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {useInView} from "@agenta/shared/hooks"
import {CardRow, FileName, SimpleTooltip} from "@agenta/ui/composed"
import {Button, cn, SkeletonBlock} from "@agenta/ui/ui"
import {DownloadSimple, WarningCircle} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {useChatFileCards} from "./chatFileCards"
import {
    CHAT_IMAGE_PREVIEW_PX,
    isInlineImage,
    isRasterImage,
    useMountResolver,
} from "./chatFileLookup"
import {chatFileResolver, fileCandidate} from "./chatFileRefs"
import {useDriveArtifactId, useDriveSessionId} from "./driveSessionContext"
import {mediaViewerAtom} from "./MediaViewer"
import {SVG_PREVIEW_CAP, useSvgImage} from "./svgPreview"
import {useDriveFileDownload} from "./useDriveFileDownload"

/** The box an SVG holds until it loads, and keeps when it has no size of its own. */
const SVG_FALLBACK_SIZE = {width: 320, height: 240}

/** An SVG's preview from the text read that also confirms its link. */
function useSvgPreview(file: {mountId: string; path: string}) {
    const read = useAtomValue(mountFileContentQueryFamily(file))
    const text = typeof read.data === "string" ? read.data : null
    const image = useSvgImage(text)
    const src = image?.src
    const bytes = image?.bytes ?? 0
    const data = useMemo(
        () => (text !== null && src ? {src, bytes, ...SVG_FALLBACK_SIZE, svg: true} : null),
        [text, src, bytes],
    )
    // Over the cap there is text but no picture: settled, and the mention stays a link.
    return {
        read,
        data,
        isPending: read.isPending || (text !== null && !image && text.length <= SVG_PREVIEW_CAP),
    }
}

function ChatInlineImageImpl({candidate}: {candidate: string}) {
    const t = useT(drivePreviewCatalog)
    const sessionId = useDriveSessionId() ?? ""
    const artifactId = useDriveArtifactId()
    const mountsPending = useAtomValue(sessionMountsQueryFamily(sessionId)).isPending
    const target = useMountResolver(sessionId, artifactId)(candidate)
    const [ref, inView] = useInView<HTMLElement>()
    const enabled = inView && Boolean(target)
    const raster = isRasterImage(candidate)
    const file = {
        mountId: enabled ? (target?.mount.id ?? "") : "",
        path: enabled ? (target?.path ?? "") : "",
    }
    const thumbnail = useAtomValue(
        mountFileThumbnailQueryFamily(
            raster ? {...file, px: CHAT_IMAGE_PREVIEW_PX} : {mountId: "", path: ""},
        ),
    )
    const svg = useSvgPreview(raster ? {mountId: "", path: ""} : file)
    const preview = raster ? thumbnail : svg
    const read = raster ? thumbnail : svg.read
    const download = useDriveFileDownload()
    const openViewer = useSetAtom(mediaViewerAtom)
    const {image: card} = useChatFileCards()
    const [shown, setShown] = useState<string | null>(null)
    const name = candidate.split("/").pop() ?? candidate
    const data = preview.data
    const loading = target ? !enabled || preview.isPending : mountsPending
    // A mention that names no file of the drive is only a word.
    if (!target && !loading) return <section ref={ref} aria-hidden className="absolute h-0 w-0" />

    if (!data && !loading)
        return (
            <CardRow
                icon={<WarningCircle className="text-destructive" />}
                title={<FileName name={name} />}
                detail={t("entityUi.drivePreview.couldNotLoadImage")}
                end={
                    <Button
                        variant="ghost"
                        size="sm"
                        className="relative"
                        onClick={() => void read.refetch()}
                    >
                        {t("entityUi.drivePreview.tryAgain")}
                    </Button>
                }
            />
        )

    const expand =
        data && target
            ? () =>
                  openViewer({
                      items: [
                          {
                              key: candidate,
                              name,
                              size: data.bytes,
                              source: {kind: "mount", mount: target.mount, path: target.path},
                          },
                      ],
                      index: 0,
                  })
            : undefined
    return (
        <figure
            ref={ref}
            className={cn(
                "group/inline-image m-0 min-w-0 overflow-hidden rounded-lg",
                card && "border border-solid border-border bg-card",
            )}
        >
            {/* One box from the first frame, so the words under it never move. */}
            <button
                type="button"
                disabled={!expand}
                aria-label={t("entityUi.drivePreview.expandName", {name})}
                onClick={expand}
                className="focus-ring-inset relative block aspect-[8/5] max-h-[360px] w-full cursor-zoom-in border-0 bg-muted p-0 disabled:cursor-default"
            >
                {data && shown === data.src ? null : (
                    <SkeletonBlock active className="absolute inset-0 rounded-none" />
                )}
                {data ? (
                    // A data or object URL; next/image cannot optimize it. An SVG stays in `<img>`.
                    <img
                        src={data.src}
                        alt={name}
                        draggable={false}
                        onLoad={() => setShown(data.src)}
                        className={cn(
                            "absolute inset-0 size-full object-contain transition-opacity duration-[var(--duration-base)] motion-reduce:transition-none",
                            shown !== data.src && "opacity-0",
                        )}
                    />
                ) : null}
            </button>
            {card ? (
                <figcaption className="flex h-12 items-center gap-3 border-0 border-t border-solid border-border-muted pl-3 pr-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                        <FileName name={name} className="text-label text-foreground" />
                        <span className="flex gap-2 text-meta text-muted-foreground">
                            <span>{fileTypeLabel(name)}</span>
                            {data ? <span>{humanSize(data.bytes)}</span> : null}
                        </span>
                    </span>
                    {data && target ? (
                        <SimpleTooltip title={t("entityUi.drivePreview.download")}>
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t("entityUi.drivePreview.downloadName", {name})}
                                onClick={() => void download(target.mount, target.path)}
                                className="text-muted-foreground opacity-0 transition-opacity duration-[var(--duration-fast)] focus-visible:opacity-100 group-focus-within/inline-image:opacity-100 group-hover/inline-image:opacity-100 [@media(hover:none)]:opacity-100"
                            >
                                <DownloadSimple size={14} />
                            </Button>
                        </SimpleTooltip>
                    ) : null}
                </figcaption>
            ) : null}
        </figure>
    )
}

export const ChatInlineImage = memo(ChatInlineImageImpl)

const isImageMention = (value: string): boolean => {
    const candidate = fileCandidate(value)
    return Boolean(candidate && isInlineImage(candidate))
}

/** One figure per file: `./a.png`, `/a.png` and `a.png` collapse on the resolved mount path. */
function ChatImageFollowUpsImpl({values}: {values: string[]}) {
    const resolveMount = useMountResolver(useDriveSessionId() ?? "", useDriveArtifactId())
    const byFile = new Map<string, string>()
    for (const value of values) {
        const candidate = fileCandidate(value)
        if (!candidate || !isInlineImage(candidate)) continue
        const target = resolveMount(candidate)
        const file = target
            ? `${target.mount.id}:${target.path}`
            : candidate.replace(/^(?:\.\/|\/)+/, "")
        if (!byFile.has(file)) byFile.set(file, candidate)
    }
    // Two pictures share a row where the column is wide; the margin only once one shows.
    return (
        <div
            className={cn(
                "relative grid gap-2 has-[figure]:my-2 has-[[data-slot=card-row]]:my-2",
                byFile.size > 1 && "@lg:grid-cols-2",
            )}
        >
            {[...byFile].map(([file, candidate]) => (
                <ChatInlineImage key={file} candidate={candidate} />
            ))}
        </div>
    )
}

const ChatImageFollowUps = memo(
    ChatImageFollowUpsImpl,
    (a, b) => a.values.join("\n") === b.values.join("\n"),
)

/** `chatFileResolver` plus inline image previews, for an agent's reply. */
export const chatReplyFileResolver = {
    ...chatFileResolver,
    renderFollowUps: (values: string[]): ReactNode => <ChatImageFollowUps values={values} />,
    claimsFollowUp: isImageMention,
}
