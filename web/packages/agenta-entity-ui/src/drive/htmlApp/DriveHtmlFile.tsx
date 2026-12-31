/** An open .html file: the running app, or its code once the person picks "View code". */
import {useCallback, useMemo, useState} from "react"

import {useReadUnsavedText} from "@agenta/entities/drive"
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
    // The code's last edit, while its save still runs: `over` is the text it replaces.
    const [unsaved, setUnsaved] = useState<{text: string; over: typeof data} | null>(null)
    const readUnsaved = useReadUnsavedText(mount, path)
    const viewAppNow = useCallback(() => {
        const text = readUnsaved()
        setUnsaved(text === null ? null : {text, over: data})
        setCode(false)
    }, [readUnsaved, data])
    const text = unsaved && unsaved.over === data ? unsaved.text : data

    const viewApp = t("entityUi.driveApp.viewApp")
    const codeMenu = useMemo<readonly PaneMenuItem[]>(
        () => [
            {
                key: "view-app",
                label: viewApp,
                icon: <AppWindowIcon aria-hidden />,
                onSelect: viewAppNow,
            },
        ],
        [viewApp, viewAppNow],
    )

    if (code) return <DriveTextFile {...props} menu={codeMenu} />
    // An app needs a drive and its text; the code view says why there is none.
    if (!mount || (!isPending && typeof text !== "string"))
        return <DriveTextFile {...props} />
    return (
        <HtmlAppBody
            mount={mount}
            path={path}
            content={text ?? null}
            displayPath={displayPath}
            readOnly={access === "read"}
            onNavigate={onNavigate}
            onViewCode={viewCode}
        />
    )
}
