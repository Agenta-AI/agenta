/** How the Files pane says a size, a time and a kind. Call during render: they read the language. */
import {fileTypeLabel, resolveDriveFileKind} from "@agenta/entities/drive"
import {createT, formatDate, formatNumber} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"

const tNow = createT(driveBrowserCatalog)

const KB = 1024
const MB = KB * 1024
const GB = MB * 1024

/** "940 B", "2.4 KB", "312 KB", "1.1 MB". */
export const sizeText = (bytes: number): string => {
    if (bytes < KB) return `${formatNumber(bytes)} B`
    const [value, unit] =
        bytes < MB ? [bytes / KB, "KB"] : bytes < GB ? [bytes / MB, "MB"] : [bytes / GB, "GB"]
    return `${formatNumber(value, {maximumFractionDigits: value < 100 ? 1 : 0})} ${unit}`
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** After this a time on the same day reads "Today". */
const RECENT_HOURS = 6

const dayStart = (at: number) => new Date(at).setHours(0, 0, 0, 0)

const dayText = (at: number, now: number): string => {
    const days = Math.round((dayStart(now) - dayStart(at)) / (24 * HOUR))
    if (days <= 0) return tNow("entityUi.driveBrowser.today")
    if (days === 1) return tNow("entityUi.driveBrowser.yesterday")
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
    return formatDate(at, {
        month: "short",
        day: "numeric",
        ...(sameYear ? {} : {year: "numeric" as const}),
    })
}

/** In a list: "Just now", "2 min ago", "1 hr ago", "Today", "Yesterday", "Mar 3". */
export const modifiedText = (at: number, now = Date.now()): string => {
    const age = now - at
    if (age < MINUTE) return tNow("entityUi.driveBrowser.justNow")
    if (age < HOUR)
        return tNow("entityUi.driveBrowser.minutesAgo", {count: Math.floor(age / MINUTE)})
    if (age < RECENT_HOURS * HOUR)
        return tNow("entityUi.driveBrowser.hoursAgo", {count: Math.floor(age / HOUR)})
    return dayText(at, now)
}

/** In a file's information: "Today, 09:40", "Mar 3, 16:20". */
export const modifiedAtText = (at: number, now = Date.now()): string =>
    `${dayText(at, now)}, ${formatDate(at, {hour: "2-digit", minute: "2-digit"})}`

/** "Markdown", "PNG image", "Spreadsheet", "CSV". */
export const kindText = (path: string): string => {
    const extension = path.split(".").pop()?.toUpperCase() ?? ""
    switch (resolveDriveFileKind(path)) {
        case "image":
            return tNow("entityUi.driveBrowser.kindImage", {type: extension})
        case "audio":
            return tNow("entityUi.driveBrowser.kindAudio", {type: extension})
        case "video":
            return tNow("entityUi.driveBrowser.kindVideo", {type: extension})
        case "spreadsheet":
            return tNow("entityUi.driveBrowser.kindSpreadsheet")
        case "document":
            return tNow("entityUi.driveBrowser.kindDocument")
        case "presentation":
            return tNow("entityUi.driveBrowser.kindPresentation")
        default:
            return fileTypeLabel(path)
    }
}

export const itemsText = (count: number): string =>
    tNow("entityUi.driveBrowser.items", {count})
