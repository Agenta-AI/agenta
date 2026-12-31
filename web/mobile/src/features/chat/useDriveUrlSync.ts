import {useCallback, useEffect, useMemo, useRef} from "react"

import {
    driveQuickLookAtomFamily,
    type DriveLinkItem,
    type DriveLinks,
    type DriveTabItem,
    useCopyText,
} from "@agenta/entity-ui/drive"
import {createT} from "@agenta/i18n"
import chatMobileSessionsCatalog from "@agenta/i18n/catalogs/chat.mobileSessions"
import {
    DRIVE_QUERY_PARAM,
    formatDriveParam,
    parseDriveParam,
    readQueryParam,
    replaceQueryParam,
    SESSION_QUERY_PARAM,
    shareUrlWithQueryParam,
    withQueryParam,
} from "@agenta/shared/utils"
import {useSetAtom} from "jotai"
import {useRouter} from "next/router"

import {drivePageUrl} from "@/lib/context"

const tNow = createT(chatMobileSessionsCatalog)

const driveParam = ({path, isFolder}: DriveLinkItem) => formatDriveParam({path, folder: isFolder})

/**
 * Mirrors the Files pane in `?drive=`: read once per session, written on each selection.
 *
 * A link's `?drive=` is taken off the page entry as it is read. On a phone the open pane pushes a
 * back entry on top of the page entry, and the selection is written there, so the page entry
 * under it must not keep the link: a reload after the pane closed would open Files again.
 */
export const useDriveUrlSync = ({
    sessionId,
    open,
    enabled,
}: {
    sessionId: string
    open: boolean
    enabled: boolean
}) => {
    const setQuickLook = useSetAtom(driveQuickLookAtomFamily(sessionId))
    const router = useRouter()

    const hydratedRef = useRef<string | null>(null)
    useEffect(() => {
        if (!enabled || !sessionId || hydratedRef.current === sessionId) return
        hydratedRef.current = sessionId
        const target = parseDriveParam(readQueryParam(DRIVE_QUERY_PARAM))
        if (!target) return
        replaceQueryParam(DRIVE_QUERY_PARAM, null)
        setQuickLook({path: target.path, exact: true, folder: target.folder})
    }, [enabled, sessionId, setQuickLook])

    // Only a close clears it; the first render is closed until the hydrated link opens the pane.
    const wasOpenRef = useRef(open)
    useEffect(() => {
        if (enabled && wasOpenRef.current && !open) replaceQueryParam(DRIVE_QUERY_PARAM, null)
        wasOpenRef.current = open
    }, [enabled, open])

    const openRef = useRef(open)
    openRef.current = open
    const sessionRef = useRef(sessionId)
    sessionRef.current = sessionId
    // Written a task later: on a phone the open pane's back entry is pushed in a microtask after
    // the pane mounts, and the explorer reports its first selection before that. Written at once,
    // the link would land on the page entry under the back entry. A pane that closed, or a session
    // that changed, in the meantime writes nothing.
    const onSelectionChange = useCallback(
        (item: DriveLinkItem) => {
            const value = driveParam(item)
            setTimeout(() => {
                if (openRef.current && sessionRef.current === sessionId)
                    replaceQueryParam(DRIVE_QUERY_PARAM, value)
            }, 0)
        },
        [sessionId],
    )

    const copy = useCopyText()
    const copyLink = useCallback(
        (item: DriveLinkItem) =>
            copy(
                shareUrlWithQueryParam(DRIVE_QUERY_PARAM, driveParam(item)),
                tNow("chat.mobileSessions.linkCopied"),
            ),
        [copy],
    )

    // Every drive opens on its own page; a session's drive names its session there.
    const {workspace_id: workspaceId, project_id: projectId} = router.query
    const basePath = router.basePath
    const openInNewTab = useCallback(
        ({mount, mountPath, path, isFolder}: DriveTabItem) => {
            let url = shareUrlWithQueryParam(DRIVE_QUERY_PARAM, driveParam({path, isFolder}))
            if (mount.slug && typeof workspaceId === "string") {
                const page = drivePageUrl(
                    {workspaceId, projectId: String(projectId ?? "")},
                    mount.slug,
                    driveParam({path: mountPath, isFolder}),
                )
                const pageWithSession = mount.session_id
                    ? withQueryParam(`http://x${page}`, SESSION_QUERY_PARAM, mount.session_id)
                    : page
                url = `${window.location.origin}${basePath}${pageWithSession}`
            }
            window.open(url, "_blank", "noopener")
        },
        [workspaceId, projectId, basePath],
    )

    const links = useMemo<DriveLinks>(() => ({copyLink, openInNewTab}), [copyLink, openInNewTab])

    return enabled ? {onSelectionChange, links} : {onSelectionChange: undefined, links: null}
}
