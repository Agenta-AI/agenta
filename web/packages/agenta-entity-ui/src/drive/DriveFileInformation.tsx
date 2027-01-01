import {Fragment, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {GroupLabel} from "@agenta/ui/composed"

import {kindText, modifiedAtText, sizeText} from "./driveFormat"
import type {DriveOpenFile} from "./openFile"

/** A path on one line: it is cut in the middle, so its last folder shows. */
const CutPath = ({path}: {path: string}) => {
    const slash = path.lastIndexOf("/")
    if (slash < 0) return <span className="block truncate">{path}</span>
    return (
        <span title={path} className="flex min-w-0">
            <span className="min-w-0 truncate">{path.slice(0, slash)}</span>
            <span className="max-w-[75%] shrink-0 truncate">{path.slice(slash)}</span>
        </span>
    )
}

const PLACE = {
    /** Under a file with no preview: the values follow the labels. */
    view: {
        box: "px-4 pt-1 pb-4 in-data-[part-size=phone]:pt-3 in-data-[phone-scale]:-mt-2",
        list: "in-data-[phone-scale]:mt-2",
        value: "truncate",
    },
    /** In the Quick Look column: the values end at its right edge, and a path wraps. */
    column: {box: "px-4 pt-3 pb-4", list: "mt-2", value: "text-right wrap-anywhere"},
}

/** What is known about a file: its kind, size, time and folder. */
export function DriveFileInformation({
    file,
    place,
}: {
    file: DriveOpenFile
    place: keyof typeof PLACE
}) {
    const t = useT(drivePreviewCatalog, driveExplorerCatalog)
    const look = PLACE[place]
    const slash = file.displayPath.lastIndexOf("/")
    const folder = slash < 0 ? "" : file.displayPath.slice(0, slash)
    const location = !folder ? (
        t("entityUi.driveExplorer.allFiles")
    ) : place === "view" ? (
        <CutPath path={folder} />
    ) : (
        folder.split("/").join(" / ")
    )
    const rows: {key: string; label: string; value: ReactNode}[] = [
        {key: "kind", label: t("entityUi.drivePreview.infoKind"), value: kindText(file.path)},
        {
            key: "size",
            label: t("entityUi.drivePreview.infoSize"),
            value: file.size === undefined ? null : sizeText(file.size),
        },
        {
            key: "modified",
            label: t("entityUi.drivePreview.infoModified"),
            value: file.modifiedAt === undefined ? null : modifiedAtText(file.modifiedAt),
        },
        {
            key: "location",
            label: t("entityUi.drivePreview.infoLocation"),
            // An attachment is in no folder.
            value: file.mount ? location : null,
        },
    ]
    return (
        <section className={look.box}>
            <GroupLabel>{t("entityUi.drivePreview.information")}</GroupLabel>
            <dl
                className={`m-0 grid grid-cols-[calc(var(--spacing)*22)_minmax(0,1fr)] in-data-[phone-scale]:grid-cols-[calc(var(--spacing)*24)_minmax(0,1fr)] gap-x-3 gap-y-2 text-label font-normal leading-5 ${look.list}`}
            >
                {rows.map(({key, label, value}) =>
                    value === null ? null : (
                        <Fragment key={key}>
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className={`m-0 min-w-0 text-foreground ${look.value}`}>{value}</dd>
                        </Fragment>
                    ),
                )}
            </dl>
        </section>
    )
}
