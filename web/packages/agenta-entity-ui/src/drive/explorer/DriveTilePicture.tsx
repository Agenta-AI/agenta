import {memo, type ReactNode, useState} from "react"

import {
    mountFileDownloadUrl,
    mountFileThumbnailQueryFamily,
    resolveDriveFileKind,
} from "@agenta/entities/drive"
import {type Mount, mountFileContentQueryFamily} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {PlayIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {driveFileIcon} from "../driveIcons"

const IMAGE_CAP = 8 * 1024 * 1024
const TEXT_CAP = 256 * 1024
/** What a page shows of its file. */
const PAGE_CHARS = 2048
const PAGE_LINES = 9

/** The thumbnail box: as wide as a pane's tile; a page's wider tiles keep that size. */
const WIDE =
    "relative box-border flex h-full w-full max-w-24 items-center justify-center overflow-hidden rounded-md border border-solid border-border-muted bg-muted"

interface PictureProps {
    mount: Mount | null
    /** Mount-relative. */
    path: string
    size: number
    modifiedAt?: number
}

/** The picture of a file on its tile: a thumbnail, its first lines, or the mark of its type. */
export const DriveTilePicture = memo(function DriveTilePicture(props: PictureProps) {
    const mark = driveFileIcon(props.path, 40)
    switch (resolveDriveFileKind(props.path)) {
        case "image":
            return props.size <= IMAGE_CAP ? <ImagePicture {...props} mark={mark} /> : mark
        case "video":
            return <VideoPicture {...props} mark={mark} />
        case "markdown":
        case "text":
        case "json":
        case "code":
            return props.size > 0 && props.size <= TEXT_CAP ? (
                <PagePicture {...props} mark={mark} />
            ) : (
                mark
            )
        case "csv":
            return props.size > 0 && props.size <= TEXT_CAP ? (
                <PagePicture {...props} table mark={mark} />
            ) : (
                mark
            )
        default:
            return mark
    }
})

function ImagePicture({mount, path, size, modifiedAt, mark}: PictureProps & {mark: ReactNode}) {
    const query = useAtomValue(
        mountFileThumbnailQueryFamily({
            mountId: mount?.id ?? "",
            path,
            version: `${modifiedAt ?? ""}-${size}`,
        }),
    )
    const [failed, setFailed] = useState(false)
    if (failed || (!query.isPending && !query.data?.src)) return mark
    const src = query.data?.src
    return (
        <span className={WIDE}>
            {src ? (
                <img
                    src={src}
                    alt=""
                    onError={() => setFailed(true)}
                    className="h-full w-full object-cover"
                />
            ) : null}
        </span>
    )
}

function VideoPicture({mount, path, mark}: PictureProps & {mark: ReactNode}) {
    const projectId = useAtomValue(projectIdAtom)
    const [failed, setFailed] = useState(false)
    const src = mountFileDownloadUrl(mount, path, projectId)
    if (!src || failed) return mark
    return (
        <span className={WIDE}>
            {/* The first frame, from a partial read. */}
            <video
                src={`${src}#t=0.1`}
                muted
                playsInline
                preload="metadata"
                onError={() => setFailed(true)}
                className="h-full w-full object-cover"
            />
            <PlayIcon aria-hidden className="absolute size-5 text-muted-foreground" />
        </span>
    )
}

const firstLines = (text: string): string[] =>
    text
        .slice(0, PAGE_CHARS)
        .split("\n")
        .filter((line) => line.trim() !== "")
        .slice(0, PAGE_LINES)

function PagePicture({
    mount,
    path,
    table = false,
    mark,
}: PictureProps & {table?: boolean; mark: ReactNode}) {
    const query = useAtomValue(mountFileContentQueryFamily({mountId: mount?.id ?? "", path}))
    if (!query.isPending && typeof query.data !== "string") return mark
    const lines = typeof query.data === "string" ? firstLines(query.data) : []
    const markdown = resolveDriveFileKind(path) === "markdown"
    return (
        <span
            aria-hidden
            className="box-border flex h-14 w-11 flex-col gap-px overflow-hidden rounded-sm border border-solid border-border-muted bg-logo-ground p-1 text-left text-[4px] leading-[5px] text-on-logo-ground/80"
        >
            {table ? (
                <TablePage lines={lines} separator={path.endsWith(".tsv") ? "\t" : ","} />
            ) : (
                lines.map((line, index) => {
                    const heading = markdown && /^#{1,6}\s/.test(line)
                    return (
                        <span
                            key={index}
                            className={
                                heading
                                    ? "whitespace-nowrap font-semibold text-on-logo-ground"
                                    : markdown
                                      ? "whitespace-nowrap"
                                      : "whitespace-pre font-mono"
                            }
                        >
                            {markdown ? line.replace(/^#{1,6}\s+/, "").replace(/[*_`]/g, "") : line}
                        </span>
                    )
                })
            )}
        </span>
    )
}

const TABLE_COLUMNS = 3

function TablePage({lines, separator}: {lines: readonly string[]; separator: string}) {
    return (
        <span className="grid grid-cols-3 border border-solid border-on-logo-ground/10">
            {lines.flatMap((line, row) =>
                Array.from({length: TABLE_COLUMNS}, (_, column) => (
                    <span
                        key={`${row}:${column}`}
                        className={
                            row === 0
                                ? "overflow-hidden whitespace-nowrap px-px font-semibold"
                                : "overflow-hidden whitespace-nowrap px-px"
                        }
                    >
                        {line.split(separator)[column]?.replace(/^"|"$/g, "") ?? ""}
                    </span>
                )),
            )}
        </span>
    )
}
