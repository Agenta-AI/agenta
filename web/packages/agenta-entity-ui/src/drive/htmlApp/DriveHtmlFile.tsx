/** An open .html file: the running app, or its code once the person picks "View code". */
import {useCallback, useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"
import type {PaneMenuItem} from "@agenta/ui/pane"
import {AppWindowIcon} from "@phosphor-icons/react"

import {useDriveFileText} from "../driveFileSource"
import {DriveTextFile} from "../DriveTextFile"
import type {DriveFileBodyProps} from "../openFile"

import {HtmlAppBody} from "./HtmlAppBody"

const NO_ROWS: readonly PaneMenuItem[] = []

export function DriveHtmlFile(props: DriveFileBodyProps) {
    const {file, access, onNavigate} = props
    const {mount, path, displayPath} = file
    const t = useT(driveAppCatalog)
    const fileKey = `${mount?.id ?? ""}/${path}`
    const [codeOf, setCodeOf] = useState<string | null>(null)
    // Another file always opens running.
    if (codeOf !== null && codeOf !== fileKey) setCodeOf(null)
    const viewCode = useCallback(() => setCodeOf(fileKey), [fileKey])
    const {data, isPending} = useDriveFileText(mount, path)

    const viewApp = t("entityUi.driveApp.viewApp")
    const codeMenu = useMemo<readonly PaneMenuItem[]>(
        () => [
            {
                key: "view-app",
                label: viewApp,
                icon: <AppWindowIcon aria-hidden />,
                onSelect: () => setCodeOf(null),
            },
        ],
        [viewApp],
    )

    if (codeOf === fileKey) return <DriveTextFile {...props} menu={codeMenu} />
    // An app needs a drive and its text; the code view says why there is none.
    if (!mount || (!isPending && typeof data !== "string"))
        return <DriveTextFile {...props} menu={NO_ROWS} />
    return (
        <HtmlAppBody
            mount={mount}
            path={path}
            content={data ?? null}
            displayPath={displayPath}
            readOnly={access === "read"}
            onNavigate={onNavigate}
            onViewCode={viewCode}
        />
    )
}
