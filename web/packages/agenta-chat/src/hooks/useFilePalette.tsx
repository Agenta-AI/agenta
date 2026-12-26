/** The `@` list (Recent, then Files); render the returned `subscribers`, they hold the listings. */
import {useCallback, useDeferredValue, useMemo, useState, type ReactNode} from "react"

import type {PaletteItem, PaletteSection, PaletteSpec} from "@agenta/editor/palette"
import {humanSize, useDelayedTrue, useSessionDriveSummary} from "@agenta/entities/drive"
import {
    useDriveArtifactId,
    useDriveRevisionId,
    useDriveSessionId,
    useLazyDriveTree,
} from "@agenta/entity-ui/drive"
import {formatNumber, useT} from "@agenta/i18n"
import chatFilePaletteCatalog from "@agenta/i18n/catalogs/chat.filePalette"
import {FileText, Folder} from "@phosphor-icons/react"

import {
    browseRows,
    parentPath,
    recentRows,
    searchRows,
    type PaletteFileRow,
} from "../assets/filePaletteRows"

/** Long enough that `@r` on the way to `@report.md` never fires the whole-tree fetch. */
const SEARCH_DELAY_MS = 180
const ROOT_PATHS = [""]
const NO_PATHS: string[] = []

/** A Recent row's age as the design writes it: "15h", "6d" (no "ago"), in the user's language. */
export function shortAge(at: number, now = Date.now()): string {
    const minutes = Math.max(1, Math.round((now - at) / 60_000))
    const [value, unit] =
        minutes < 60
            ? [minutes, "minute"]
            : minutes < 24 * 60
              ? [Math.round(minutes / 60), "hour"]
              : [Math.round(minutes / (24 * 60)), "day"]
    return formatNumber(value, {style: "unit", unit, unitDisplay: "narrow"})
}

export interface FilePalette {
    /** Undefined when off or outside a conversation: the composer then mounts no `@` list. */
    spec?: PaletteSpec
    /** Render this (it renders null); it drives the drive listings. */
    subscribers: ReactNode
}

export function useFilePalette({enabled = false}: {enabled?: boolean} = {}): FilePalette {
    const t = useT(chatFilePaletteCatalog)
    const sessionId = useDriveSessionId() ?? ""
    const artifactId = useDriveArtifactId() ?? undefined
    const revisionId = useDriveRevisionId() ?? undefined
    const active = enabled && Boolean(sessionId)

    const [query, setQuery] = useState<string | null>(null)
    // Read once `@` opens: every session mounts this composer, and most never type it.
    const opened = active && query !== null
    const drive = useSessionDriveSummary(
        opened ? sessionId : "",
        opened ? artifactId : undefined,
        opened ? revisionId : undefined,
    )
    const deferredQuery = useDeferredValue(query ?? "")
    const searching = deferredQuery.trim() !== ""
    const searchActive = useDelayedTrue(searching, SEARCH_DELAY_MS)
    const lazy = useLazyDriveTree(
        drive,
        query === null ? NO_PATHS : ROOT_PATHS,
        searchActive,
        false,
    )

    const toItem = useCallback(
        (row: PaletteFileRow, keyPrefix: string): PaletteItem => {
            const parent = parentPath(row.path)
            const where = parent
                ? `${parent}/`
                : keyPrefix === "recent"
                  ? t("chat.filePalette.recent")
                  : ""
            return {
                key: `${keyPrefix}:${row.path}`,
                label: row.isFolder ? `${row.name}/` : row.name,
                description: row.isFolder
                    ? row.itemCount === undefined
                        ? t("chat.filePalette.folder")
                        : t("chat.filePalette.folderItems", {count: row.itemCount})
                    : [where, row.size !== undefined ? humanSize(row.size) : ""]
                          .filter(Boolean)
                          .join(" · "),
                tail: keyPrefix === "recent" && row.touchedAt ? shortAge(row.touchedAt) : undefined,
                icon: row.isFolder ? <Folder size={14} /> : <FileText size={14} />,
                kind: "insert",
                // The presented drive path: the name the runner links into the working folder.
                insertText: row.isFolder ? `${row.path}/` : row.path,
                insertAs: "chip",
                chip: row.isFolder ? "folder" : "file",
                openQuery: row.isFolder ? `${row.path}/` : undefined,
            }
        },
        [t],
    )

    const sections = useMemo<PaletteSection[]>(() => {
        if (!active) return []
        const filesTitle = t("chat.filePalette.files")
        if (searching) {
            const hits = searchRows(lazy.files, "", deferredQuery)
            return hits.length
                ? [{key: "files", title: filesTitle, items: hits.map((r) => toItem(r, "files"))}]
                : []
        }
        const recents = recentRows(drive.recents)
        const recentPaths = new Set(recents.map((r) => r.path))
        // A file already listed as recent would read as a duplicate row.
        const files = browseRows(lazy.files, "").filter((r) => !recentPaths.has(r.path))
        return [
            {
                key: "recent",
                title: t("chat.filePalette.recent"),
                items: recents.map((r) => toItem(r, "recent")),
            },
            {key: "files", title: filesTitle, items: files.map((r) => toItem(r, "files"))},
        ].filter((section) => section.items.length > 0)
    }, [active, searching, lazy.files, deferredQuery, drive.recents, toItem, t])

    // A held-back search is still loading: an empty state would claim the drive has no match.
    const loading = searching ? !searchActive || lazy.searchLoading : !lazy.loadedDirs.has("")

    const spec = useMemo<PaletteSpec | undefined>(() => {
        if (!active) return undefined
        return {
            key: "files",
            trigger: "@",
            // Paths hold slashes, so `@docs/gui` stays one run.
            allowSlashInQuery: true,
            label: t("chat.filePalette.files"),
            sections,
            // Rows arrive filtered and capped; ranking them again would fight the order.
            filterMode: "none",
            onQueryChange: setQuery,
            pickVerb: t("chat.filePalette.insert"),
            loading,
            emptyLabel: t("chat.filePalette.files"),
            emptyText: (q) =>
                q ? t("chat.filePalette.noMatch", {query: q}) : t("chat.filePalette.noFiles"),
        }
    }, [active, sections, loading, t])

    return {spec, subscribers: lazy.subscribers}
}
