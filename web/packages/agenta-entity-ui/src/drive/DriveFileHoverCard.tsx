/** A file link's hover card; it reuses the reads the link and the inline figure already make. */
import type {ReactNode} from "react"

import {
    mountFileThumbnailQueryFamily,
    resolveDriveFileKind,
    type DriveFileKind,
} from "@agenta/entities/drive"
import {mountFileContentQueryFamily} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {FileName, IconTile} from "@agenta/ui/composed"
import {Button, cn, SkeletonBlock} from "@agenta/ui/ui"
import {CaretRight} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {CHAT_IMAGE_PREVIEW_PX, isRasterImage, useMountResolver} from "./chatFileLookup"
import {driveFileIcon} from "./driveIcons"
import {useDriveArtifactId, useDriveSessionId} from "./driveSessionContext"
import {isSvgPath, useSvgImage} from "./svgPreview"

const TEXT_KINDS = new Set<DriveFileKind>(["markdown", "text", "code", "json", "csv", "html"])
const SNIPPET_LINES = 12
const SNIPPET_CHARS = 4096
const TABLE_ROWS = 6
const TABLE_COLUMNS = 4
const NO_FILE = {mountId: "", path: ""}

/** The first `count` lines, found without splitting the whole body. */
const firstLines = (text: string, count: number): string => {
    let end = -1
    for (let line = 0; line < count; line++) {
        end = text.indexOf("\n", end + 1)
        if (end < 0 || end > SNIPPET_CHARS) return text.slice(0, SNIPPET_CHARS)
    }
    return text.slice(0, end)
}

/** What the card can show of the file. */
type Preview =
    | {kind: "loading"}
    | {kind: "image"; src: string}
    | {kind: "markdown" | "code" | "table"; text: string}
    | {kind: "failed"; retry: () => void}
    | {kind: "none"}

/** Markdown read as a page: headings in ink, the rest muted. */
const MarkdownPage = ({text}: {text: string}) => (
    <div className="flex flex-col gap-1 p-3 text-meta text-muted-foreground">
        {text
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line, at) => {
                const plain = line
                    .replace(/^#{1,6}\s+|^[-*+]\s+|^\d+\.\s+/, "")
                    .replace(/[*_`]/g, "")
                return (
                    <span
                        key={at}
                        className={cn(
                            /^#{1,6}\s/.test(line) && "font-semibold text-foreground",
                            at === 0 && "text-label",
                        )}
                    >
                        {plain}
                    </span>
                )
            })}
    </div>
)

const CodePage = ({text}: {text: string}) => (
    <pre className="m-0 p-3 font-mono text-code-sm leading-[18px] text-foreground">
        {text.split("\n").map((line, at) => (
            <span key={at} className="flex gap-3 whitespace-pre">
                <span className="w-3 shrink-0 text-right text-muted-foreground">{at + 1}</span>
                {line}
            </span>
        ))}
    </pre>
)

const isNumber = (cell: string) => /^[\d.,%$€£-]+$/.test(cell.trim())

const TablePage = ({text}: {text: string}) => {
    const [head = [], ...rows] = text
        .split("\n")
        .slice(0, TABLE_ROWS)
        .map((line) => line.split(",").slice(0, TABLE_COLUMNS))
    const align = (cell: string | undefined) =>
        cell && isNumber(cell) ? "text-right" : "text-left"
    return (
        <table className="w-full border-collapse text-meta tabular-nums">
            <thead>
                <tr>
                    {head.map((cell, at) => (
                        <th
                            key={at}
                            className={cn(
                                "truncate border-0 border-b border-solid border-border-muted px-3 py-1.5 font-normal text-muted-foreground",
                                align(rows[0]?.[at]),
                            )}
                        >
                            {cell}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {rows.map((row, r) => (
                    <tr key={r}>
                        {row.map((cell, at) => (
                            <td
                                key={at}
                                className={cn(
                                    "truncate border-0 border-b border-solid border-border-muted px-3 py-1.5 text-foreground",
                                    align(cell),
                                )}
                            >
                                {cell}
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    )
}

const FADE = "h-full [mask-image:linear-gradient(#000_60%,transparent)]"

const previewBed = (preview: Preview): ReactNode => {
    switch (preview.kind) {
        case "loading":
            return (
                <div className="size-full p-3">
                    <SkeletonBlock active className="size-full rounded-md" />
                </div>
            )
        case "image":
            // A data or object URL; next/image cannot optimize it.
            return <img src={preview.src} alt="" className="block size-full object-cover" />
        case "markdown":
            return (
                <div className={FADE}>
                    <MarkdownPage text={preview.text} />
                </div>
            )
        case "code":
            return (
                <div className={FADE}>
                    <CodePage text={preview.text} />
                </div>
            )
        case "table":
            return (
                <div className={FADE}>
                    <TablePage text={preview.text} />
                </div>
            )
        case "failed":
        case "none":
            return null
        default: {
            const unreachable: never = preview
            return unreachable
        }
    }
}

const useFilePreview = (path: string): Preview => {
    const target = useMountResolver(useDriveSessionId() ?? "", useDriveArtifactId())(path)
    const kind = resolveDriveFileKind(path)
    const file = target ? {mountId: target.mount.id, path: target.path} : NO_FILE
    const raster = isRasterImage(path)
    const svgFile = isSvgPath(path)
    const readsText = TEXT_KINDS.has(kind) || svgFile

    const thumbnail = useAtomValue(
        mountFileThumbnailQueryFamily(raster ? {...file, px: CHAT_IMAGE_PREVIEW_PX} : NO_FILE),
    )
    const content = useAtomValue(mountFileContentQueryFamily(readsText ? file : NO_FILE))
    const text = typeof content.data === "string" ? content.data : null
    const svg = useSvgImage(svgFile ? text : null)

    const read = raster ? thumbnail : readsText ? content : null
    if (!target || !read) return {kind: "none"}
    if (read.isPending) return {kind: "loading"}
    if (raster)
        return thumbnail.data
            ? {kind: "image", src: thumbnail.data.src}
            : {kind: "failed", retry: () => void thumbnail.refetch()}
    if (text === null) return {kind: "failed", retry: () => void content.refetch()}
    if (svgFile) return svg ? {kind: "image", src: svg.src} : {kind: "none"}
    const snippet = firstLines(text, SNIPPET_LINES)
    const page = kind === "markdown" ? "markdown" : kind === "csv" ? "table" : "code"
    return {kind: page, text: snippet}
}

/**
 * A file's card over its name: a 144px preview, then a 40px line on muted with the name. With no
 * preview it is one 48px row with the 24px file mark, as on every hover card. The whole card is
 * one link that opens the file; on hover its name line turns a shade darker and the arrow dark. A
 * failed preview is not a link, so Try again is the one thing on it to click.
 */
export function DriveFileHoverCard({path, onOpen}: {path: string; onOpen: () => void}) {
    const t = useT(drivePreviewCatalog)
    const preview = useFilePreview(path)
    const name = path.split("/").pop() ?? path
    const bed = previewBed(preview)
    const failed = preview.kind === "failed"
    return (
        // A click anywhere on the card opens the file. The arrow's button is the keyboard's way in,
        // and its click reaches this same handler.
        <div
            className={cn("group/file flex w-72 max-w-full flex-col", !failed && "cursor-pointer")}
            onClick={failed ? undefined : onOpen}
        >
            {bed ? <div className="h-36 overflow-hidden">{bed}</div> : null}
            <div
                className={cn(
                    "flex min-w-0 items-center gap-2 pr-2 pl-3",
                    bed ? "h-10 bg-muted" : "h-12",
                    !failed && "group-hover/file:bg-accent",
                )}
            >
                {bed ? null : (
                    <IconTile size={24}>{driveFileIcon(path, 14, "text-current")}</IconTile>
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                    <FileName name={name} className="text-label text-popover-foreground" />
                    {failed ? (
                        <span role="alert" className="truncate text-meta text-muted-foreground">
                            {t("entityUi.drivePreview.couldNotLoadPreview")}
                        </span>
                    ) : null}
                </span>
                {failed ? (
                    <Button variant="ghost" size="sm" onClick={preview.retry}>
                        {t("entityUi.drivePreview.tryAgain")}
                    </Button>
                ) : (
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("entityUi.drivePreview.openName", {name})}
                        className="text-muted-foreground hover:bg-transparent group-hover/file:text-foreground"
                    >
                        <CaretRight size={12} />
                    </Button>
                )}
            </div>
        </div>
    )
}
