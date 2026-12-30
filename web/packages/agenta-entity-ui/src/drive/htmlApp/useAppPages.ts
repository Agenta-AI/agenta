/** The app's page on screen, and the ones behind it. A link out of the app opens in the drive. */
import {useCallback, useEffect, useState} from "react"

import {parentOf, type HtmlAppHost} from "@agenta/entities/drive"

import {isExternalUrl, resolveRel, withinDir} from "./assemble"

export function useAppPages({
    host,
    dir,
    entryPath,
    onMove,
    onNavigate,
    toDisplayPath,
}: {
    host: HtmlAppHost
    /** App dir, mount-relative. */
    dir: string
    entryPath: string
    /** The page on screen changes. */
    onMove: () => void
    onNavigate?: (path: string) => void
    toDisplayPath: (path: string) => string
}) {
    const [pages, setPages] = useState<{path: string; behind: readonly string[]}>({
        path: entryPath,
        behind: [],
    })
    const {path} = pages

    useEffect(
        () =>
            host.onNav((href) => {
                const clean = href.split(/[?#]/)[0]
                if (!clean || isExternalUrl(clean)) return
                const target = resolveRel(parentOf(path), clean)
                if (!withinDir(dir, target)) {
                    onNavigate?.(toDisplayPath(target))
                    return
                }
                setPages(({behind}) => ({path: target, behind: [...behind, path]}))
                onMove()
            }),
        [host, path, dir, onMove, onNavigate, toDisplayPath],
    )

    const goBack = useCallback(() => {
        setPages((current) => {
            const previous = current.behind.at(-1)
            return previous === undefined
                ? current
                : {path: previous, behind: current.behind.slice(0, -1)}
        })
        onMove()
    }, [onMove])

    return {path, back: pages.behind.length > 0 ? goBack : null}
}
