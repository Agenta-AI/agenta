import {memo, useMemo, type ReactNode} from "react"

import {humanSize, mountFileThumbnailQueryFamily} from "@agenta/entities/drive"
import {mountFileContentQueryFamily, sessionMountsQueryFamily} from "@agenta/entities/session"
import {useInView} from "@agenta/shared/hooks"
import {cn} from "@agenta/ui/ui"
import {useAtomValue, useSetAtom} from "jotai"

import {
    CHAT_IMAGE_PREVIEW_PX,
    isInlineImage,
    isRasterImage,
    useMountResolver,
} from "./chatFileLookup"
import {chatFileResolver, fileCandidate} from "./chatFileRefs"
import {useDriveArtifactId, useDriveSessionId} from "./driveSessionContext"
import {ImageCard} from "./ImageCard"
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
    const name = candidate.split("/").pop() ?? candidate
    const data = preview.data
    const loading = target ? !enabled || preview.isPending : mountsPending
    // A mention that names no file of the drive is only a word.
    if (!target && !loading) return <section ref={ref} aria-hidden className="absolute h-0 w-0" />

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
        <ImageCard
            ref={ref}
            name={name}
            src={data?.src}
            size={data ? humanSize(data.bytes) : undefined}
            failed={!data && !loading}
            onRetry={() => void read.refetch()}
            onExpand={expand}
            onDownload={data && target ? () => void download(target.mount, target.path) : undefined}
        />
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
                byFile.size > 1 && "@[608px]:grid-cols-2",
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
