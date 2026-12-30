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

export function DriveHtmlFile(props: DriveFileBodyProps) {
    const {file, access, onNavigate} = props
    const {mount, path, displayPath} = file
    const t = useT(driveAppCatalog)
    const [code, setCode] = useState(false)
    const viewCode = useCallback(() => setCode(true), [])
    const {data, isPending} = useDriveFileText(mount, path)

    const viewApp = t("entityUi.driveApp.viewApp")
    const codeMenu = useMemo<readonly PaneMenuItem[]>(
        () => [
            {
                key: "view-app",
                label: viewApp,
                icon: <AppWindowIcon aria-hidden />,
                onSelect: () => setCode(false),
            },
        ],
        [viewApp],
    )

    if (code) return <DriveTextFile {...props} menu={codeMenu} />
    // An app needs a drive and its text; the code view says why there is none.
    if (!mount || (!isPending && typeof data !== "string"))
        return <DriveTextFile {...props} />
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
