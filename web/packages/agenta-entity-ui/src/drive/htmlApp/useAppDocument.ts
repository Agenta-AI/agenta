/** Assembles the page on screen into one document. Null while it is on its way. */
import {useEffect, useRef, useState} from "react"

import {buildRunFrame} from "@agenta/entities/drive"
import {createT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"

import {assembleRunDocument, type AssembleIo} from "./assemble"

const tNow = createT(driveAppCatalog)

export interface AppDocument {
    srcDoc: string
    /** New for each page, so each gets a fresh iframe and a fresh first load. */
    version: number
}

export function useAppDocument({
    path,
    entryPath,
    entryContent,
    dir,
    io,
    kitCss,
    bridgeStub,
    title,
    resolveTokens,
    run,
    onError,
}: {
    path: string
    entryPath: string
    entryContent: string
    dir: string
    io: AssembleIo | null
    kitCss: string | null
    bridgeStub?: string
    title?: string
    resolveTokens: () => Record<string, string>
    /** Reload raises it. */
    run: number
    onError: (message: string) => void
}): AppDocument | null {
    const [doc, setDoc] = useState<AppDocument | null>(null)
    const version = useRef(0)

    // The entry uses the text the caller holds; a sibling page is read through `io`.
    useEffect(() => {
        let alive = true
        setDoc(null)
        const show = (html: string) => {
            version.current += 1
            setDoc({srcDoc: buildRunFrame(html), version: version.current})
        }
        const load = async () => {
            const html = path === entryPath ? entryContent : io ? await io.fetchText(path) : null
            if (!alive) return
            if (html === null) {
                onError(tNow("entityUi.driveApp.pageNotFound", {path}))
                show("")
                return
            }
            const result = await assembleRunDocument(html, {
                dir,
                io,
                tokens: resolveTokens(),
                kitCss,
                bridgeStub,
                title,
            })
            if (!alive) return
            result.errors.forEach(onError)
            show(result.html)
        }
        void load()
        return () => {
            alive = false
        }
        // `resolveTokens` is read here only; a theme change goes through `host.setTheme`.
    }, [path, entryPath, entryContent, io, dir, kitCss, bridgeStub, title, run, onError])

    return doc
}
