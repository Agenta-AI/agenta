/** The running app in a sandboxed iframe, under at most one notice. */
import {useCallback, useEffect, useRef, useState} from "react"

import {PreviewCommentLayer} from "@agenta/editor/quote-selection"
import {SANDBOX_FLAGS, type HtmlAppHost} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"
import {usePaneLayout} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/ui"

import {AppNotice, pickNotice} from "./AppNotice"
import type {AssembleIo} from "./assemble"
import {HtmlAppSkeleton} from "./HtmlAppStarting"
import {resolveKitTokens} from "./kit"
import {useAppComments} from "./useAppComments"
import {useAppDocument} from "./useAppDocument"
import {useAppErrors} from "./useAppErrors"
import {useAppPages} from "./useAppPages"
import {hintPlace, useHtmlAppChrome, type HtmlAppHeader} from "./useHtmlAppChrome"
import {useRootThemeChange} from "./useRootThemeChange"
import {useRunFrame} from "./useRunFrame"

/** Kit tokens read off the host document's root; `{}` without a DOM. */
export const resolveHostKitTokens = (): Record<string, string> =>
    typeof document === "undefined" ? {} : resolveKitTokens(document.documentElement)

export interface RunViewProps {
    host: HtmlAppHost
    /** App dir, mount-relative (`""` for the root). */
    dir: string
    /** Mount-relative path of the entry file. */
    entryPath: string
    /** The entry file's text (the caller owns the query). */
    entryContent: string
    io: AssembleIo | null
    /** Kit stylesheet; null when the manifest disables the kit. */
    kitCss: string | null
    bridgeStub?: string
    /** Fallback document title (manifest name, else the file name) when the page has none. */
    title?: string
    /** Token resolver; defaults to {@link resolveHostKitTokens}. */
    resolveTokens?: () => Record<string, string>
    /** Tab shown/hidden → `host.setVisible`. */
    visible?: boolean
    /** Paths that changed underneath the app (from `useChangedHint`). */
    changedPaths?: string[]
    /** Called on Reload (the caller clears the changed hint). */
    onReload?: () => void
    /** Navigation OUTSIDE the app dir: open that file in the drive. */
    onNavigate?: (path: string) => void
    /** Maps a mount-relative path to the presented one for `onNavigate` (default: identity). */
    toDisplayPath?: (path: string) => string
    /** Mount the app lives in; a preview comment records it. */
    mountId?: string
    /** What the pane's header offers for this app, beside Reload and Back. */
    header?: HtmlAppHeader
    className?: string
}

const NO_CHANGES: string[] = []
const BARE_HEADER: HtmlAppHeader = {access: null, onViewCode: null}
const samePath = (path: string) => path

export function RunView({
    host,
    dir,
    entryPath,
    entryContent,
    io,
    kitCss,
    bridgeStub,
    title,
    resolveTokens = resolveHostKitTokens,
    visible = true,
    changedPaths = NO_CHANGES,
    onReload,
    onNavigate,
    toDisplayPath = samePath,
    mountId,
    header = BARE_HEADER,
    className,
}: RunViewProps) {
    const t = useT(driveAppCatalog)
    const layout = usePaneLayout()
    const rootRef = useRef<HTMLDivElement>(null)
    const [run, setRun] = useState(0)
    const {frameRef, onLoad, stopped, resume} = useRunFrame(host)
    const {errors, push: pushError, clear: clearErrors} = useAppErrors(host)

    /** Another page, or the same one again: a fresh document with nothing to report yet. */
    const startPage = useCallback(() => {
        resume()
        clearErrors()
    }, [resume, clearErrors])
    const {path, back} = useAppPages({
        host,
        dir,
        entryPath,
        onMove: startPage,
        onNavigate,
        toDisplayPath,
    })
    const doc = useAppDocument({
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
        onError: pushError,
    })
    const reload = useCallback(() => {
        startPage()
        setRun((n) => n + 1)
        onReload?.()
    }, [startPage, onReload])

    useEffect(() => host.setVisible(visible), [host, visible])
    useRootThemeChange(() => host.setTheme(resolveTokens()))
    useHtmlAppChrome({header, onReload: reload, onBack: back})
    const comments = useAppComments({
        host,
        frameRef,
        rootRef,
        path,
        displayPath: toDisplayPath(path),
        mountId,
        docVersion: doc?.version ?? null,
    })

    const {access} = header
    const notice = pickNotice({
        // With errors on the line, the list also says why the app is gone.
        errors:
            stopped && errors.length > 0
                ? [...errors, t("entityUi.driveApp.navigationStopped")]
                : errors,
        changed: changedPaths.length > 0,
        stopped,
        onAllowEditing:
            access && hintPlace(access.hint, layout) === "line" ? access.openSetting : null,
    })

    return (
        <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
            <AppNotice notice={notice} onReload={reload} />
            {doc === null ? (
                <HtmlAppSkeleton />
            ) : stopped ? (
                <div data-slot="run-stopped" className="min-h-0 flex-1" />
            ) : (
                // No allow-same-origin: the app is an opaque origin and reaches the drive only over
                // the port the host hands it on load. The srcdoc is the wrapper from
                // `buildRunFrame`, which holds the app in a nested frame that cannot navigate out.
                <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col">
                    <iframe
                        key={doc.version}
                        ref={frameRef}
                        srcDoc={doc.srcDoc}
                        sandbox={SANDBOX_FLAGS}
                        onLoad={onLoad}
                        title={title ?? t("entityUi.driveApp.app")}
                        className="min-h-0 w-full flex-1 border-0 bg-background"
                    />
                    <PreviewCommentLayer rootRef={rootRef} {...comments} />
                </div>
            )}
        </div>
    )
}
