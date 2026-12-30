/** What went wrong in this run, as lines a person can read and copy. */
import {useCallback, useEffect, useState} from "react"

import type {HtmlAppHost, HtmlAppHostError} from "@agenta/entities/drive"
import {createT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"

// Errors are described when the app reports them, outside render.
const tNow = createT(driveAppCatalog)

const describeError = (e: HtmlAppHostError): string => {
    if (e.kind === "script")
        return e.line
            ? tNow("entityUi.driveApp.scriptErrorLine", {line: e.line, message: e.message})
            : tNow("entityUi.driveApp.scriptError", {message: e.message})
    const where = [e.method, e.path].filter(Boolean).join(" ")
    return `${where ? `${where}: ` : ""}${e.message}`
}

export function useAppErrors(host: HtmlAppHost) {
    const [errors, setErrors] = useState<readonly string[]>([])
    const push = useCallback((message: string) => {
        setErrors((prev) => (prev.at(-1) === message ? prev : [...prev, message]))
    }, [])
    const clear = useCallback(() => setErrors([]), [])
    // Bridge rejections, and script errors the stub forwards.
    useEffect(() => host.onError((e) => push(describeError(e))), [host, push])
    return {errors, push, clear}
}
