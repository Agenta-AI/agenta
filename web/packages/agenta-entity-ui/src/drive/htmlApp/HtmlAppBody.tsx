/** The HTML app viewer: runs the app in its folder and asks for file access on demand. */
import {useCallback, useContext, useEffect, useMemo, useRef, useState} from "react"

import {createHtmlAppHost, fetchMountFileBlob, type HtmlAppHost} from "@agenta/entities/drive"
import type {Mount} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {AccessQuestion} from "./AppAccessDialogs"
import {blobToDataUri, dirOf, type AssembleIo} from "./assemble"
import {defaultGrants, effectiveAccess, HtmlAppEnvContext} from "./htmlAppEnv"
import {HtmlAppStarting} from "./HtmlAppStarting"
import {KIT_CSS} from "./kit"
import {resolveHostKitTokens, RunView} from "./RunView"
import {useAccessQuestion} from "./useAccessQuestion"
import {useAppAccess} from "./useAppAccess"
import {useAppManifest} from "./useAppManifest"
import {useChangedHint} from "./useChangedHint"

/** Mount-backed {@link AssembleIo}; null without a mount. */
export const useMountAssembleIo = (mountId: string | null, projectId: string | null) =>
    useMemo<AssembleIo | null>(() => {
        if (!mountId || !projectId) return null
        return {
            fetchText: async (path) => {
                const blob = await fetchMountFileBlob({mountId, projectId, path})
                return blob ? blob.text() : null
            },
            fetchDataUri: async (path) =>
                blobToDataUri(await fetchMountFileBlob({mountId, projectId, path})),
        }
    }, [mountId, projectId])

/** A stable id per host instance, for keying the view that attaches it. */
const hostKeys = new WeakMap<HtmlAppHost, number>()
let nextHostKey = 0
const hostKey = (host: HtmlAppHost): number => {
    let key = hostKeys.get(host)
    if (key === undefined) {
        key = ++nextHostKey
        hostKeys.set(host, key)
    }
    return key
}

const nameOf = (path: string) => path.split("/").pop() ?? path

/** Without a manifest: the file's name, or its folder's for an `index.html`. */
const defaultAppName = (path: string, dir: string) => {
    const stem = nameOf(path).replace(/\.[^.]+$/, "")
    return stem === "index" && dir ? nameOf(dir) : stem
}

export interface HtmlAppBodyProps {
    mount: Mount | null
    /** Mount-relative path of the HTML file. */
    path: string
    /** Its source text (the caller owns the query); null while it loads. */
    content: string | null
    /** Presented path of this file; links outside the app resolve against its folder. */
    displayPath?: string
    /** The app gets no write access, and its choices offer none. */
    readOnly?: boolean
    /** Open another drive file (a link outside the app resolves to its path). */
    onNavigate?: (path: string) => void
    /** More › View code. */
    onViewCode?: () => void
    /** The pane is on screen (a hidden tab pauses the app via `host.setVisible`). */
    visible?: boolean
}

export function HtmlAppBody({
    mount,
    path,
    content,
    displayPath = path,
    readOnly = false,
    onNavigate,
    onViewCode,
    visible = true,
}: HtmlAppBodyProps) {
    const env = useContext(HtmlAppEnvContext)
    const projectId = useAtomValue(projectIdAtom)
    const mountId = mount?.id ?? null
    const mountIo = useMountAssembleIo(mountId, projectId || null)
    const io = env.io === undefined ? mountIo : env.io
    const grants = env.grants ?? defaultGrants
    const canEditMounts = !readOnly && (env.canEditMounts ?? !!mountId)
    const dir = dirOf(path)

    const {manifest, loaded: manifestLoaded} = useAppManifest(mountId ? io : null, dir)
    const declared = manifest?.access
    const appName = manifest?.name ?? defaultAppName(path, dir)
    const folderName = nameOf(dirOf(displayPath)) || "/"

    const {question, needsWrite, requestAccess, answer, cancel} = useAccessQuestion({
        mountId,
        dir,
        grants,
        canEditMounts,
        declared,
    })
    const {dialog, ...access} = useAppAccess({
        mountId,
        dir,
        folder: folderName,
        appName,
        grants,
        canEditMounts,
        needsWrite,
    })

    // Callers reuse this body across files without a key: show a host only for its own folder.
    const folder = `${mountId ?? ""}/${dir}`
    const [built, setBuilt] = useState<{host: HtmlAppHost; folder: string} | null>(null)
    const host = built?.folder === folder ? built.host : null

    const hint = useChangedHint({
        mountId,
        projectId: projectId || null,
        dir,
        host,
        enabled: !!host,
    })
    const onWriteRef = useRef(hint.onWrite)
    onWriteRef.current = hint.onWrite

    // One host per folder, running at once with the stored answer; a call needing more asks.
    useEffect(() => {
        if (!mountId || !manifestLoaded) return
        const stored = () =>
            effectiveAccess(grants.get(mountId, dir)?.level ?? null, canEditMounts)
        const createHost = env.createHost ?? createHtmlAppHost
        const next = createHost({
            mountId,
            projectId: projectId || "",
            dir,
            grant: stored(),
            requestAccess,
            tokens: (env.resolveTokens ?? resolveHostKitTokens)(),
            visible,
            onWrite: () => onWriteRef.current(),
        })
        // A stored change (the setting, another view of this app) applies to the running app.
        const unsubscribe = grants.subscribe(() => next.setAccess?.(stored()))
        setBuilt({host: next, folder: `${mountId}/${dir}`})
        return () => {
            unsubscribe()
            next.detach()
            cancel()
            setBuilt(null)
        }
        // `visible` is pushed through host.setVisible by RunView; it must not recreate the host.
    }, [
        mountId,
        projectId,
        dir,
        manifestLoaded,
        grants,
        canEditMounts,
        requestAccess,
        cancel,
        env.createHost,
        env.resolveTokens,
    ])

    // `onNavigate` speaks presented paths; RunView resolves mount-relative ones.
    const toDisplayPath = useCallback(
        (p: string) => {
            const prefix = displayPath.endsWith(path)
                ? displayPath.slice(0, displayPath.length - path.length)
                : ""
            return `${prefix}${p}`
        },
        [displayPath, path],
    )

    const header = {access, onViewCode: onViewCode ?? null}
    return (
        <>
            {host && content !== null ? (
                <RunView
                    // A new entry or host is a new run: fresh frame, page and back stack.
                    key={`${path}:${hostKey(host)}`}
                    host={host}
                    dir={dir}
                    entryPath={path}
                    entryContent={content}
                    header={header}
                    io={io}
                    kitCss={manifest?.kit === false ? null : (env.kitCss ?? KIT_CSS)}
                    bridgeStub={env.bridgeStub}
                    title={appName}
                    resolveTokens={env.resolveTokens}
                    visible={visible}
                    changedPaths={hint.changedPaths}
                    onReload={hint.clear}
                    onNavigate={onNavigate}
                    toDisplayPath={toDisplayPath}
                    mountId={mountId ?? undefined}
                />
            ) : (
                <HtmlAppStarting header={header} />
            )}
            {question ? (
                <AccessQuestion
                    key={question.id}
                    open={question.open}
                    appName={appName}
                    folder={folderName}
                    need={question.need}
                    writeUnavailable={declared === "read-write" && !canEditMounts}
                    onAnswer={answer}
                />
            ) : null}
            {dialog}
        </>
    )
}
