/**
 * The icons of files and folders. Its own light module: a chip or a card needs only the icon, not
 * the renderers.
 */
import {resolveDriveFileKind} from "@agenta/entities/drive"
import {cn} from "@agenta/ui/ui"
import {
    FileAudioIcon,
    FileCodeIcon,
    FileCsvIcon,
    FileDocIcon,
    FileHtmlIcon,
    FileIcon,
    FileImageIcon,
    FilePdfIcon,
    FilePptIcon,
    FilePyIcon,
    FileTextIcon,
    FileVideoIcon,
    FileXlsIcon,
    FileZipIcon,
    FolderIcon,
    FolderOpenIcon,
    type Icon,
} from "@phosphor-icons/react"

const iconOf = (path: string): Icon => {
    switch (resolveDriveFileKind(path)) {
        case "markdown":
        case "text":
            return FileTextIcon
        case "json":
            return FileCodeIcon
        case "code":
            return path.toLowerCase().endsWith(".py") ? FilePyIcon : FileCodeIcon
        case "csv":
            return FileCsvIcon
        case "html":
            return FileHtmlIcon
        case "image":
            return FileImageIcon
        case "pdf":
            return FilePdfIcon
        case "audio":
            return FileAudioIcon
        case "video":
            return FileVideoIcon
        case "spreadsheet":
            return FileXlsIcon
        case "document":
            return FileDocIcon
        case "presentation":
            return FilePptIcon
        case "other":
            return /\.(zip|gz|tar|tgz|rar|7z)$/i.test(path) ? FileZipIcon : FileIcon
    }
}

/** The icon of a file by its type. "text-current" takes the color of the text around it. */
export const driveFileIcon = (path: string, size = 14, className = "text-muted-foreground") => {
    const Glyph = iconOf(path)
    return <Glyph aria-hidden size={size} className={cn("shrink-0", className)} />
}

/** A folder beside other icons: an outline in the text color. */
export const DriveFolderGlyph = ({size = 14}: {size?: number}) => (
    <FolderIcon aria-hidden size={size} className="shrink-0 text-muted-foreground" />
)

/** A folder in the explorer: filled, in the folder blue. */
export const DriveFolderIcon = ({open = false, size}: {open?: boolean; size: number}) => {
    const Glyph = open ? FolderOpenIcon : FolderIcon
    return (
        <Glyph
            aria-hidden
            weight="fill"
            size={size}
            className="shrink-0 text-[color-mix(in_srgb,var(--info)_58%,var(--background))]"
        />
    )
}
