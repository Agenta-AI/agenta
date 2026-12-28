import {useCallback, useMemo} from "react"

import {
    archiveSessionRemote,
    deleteSessionRemote,
    setSessionHeader,
    unarchiveSessionRemote,
} from "@agenta/entities/session"
import {createT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {shareUrl} from "@agenta/sessions/link"
import {pinnedSessionIdsAtom, toggleSessionPinAtom, unpinSessionAtom} from "@agenta/sessions/state"
import {PINNED_SUBTREE_QUERY_KEY} from "@agenta/sessions/tree"
import {projectIdAtom} from "@agenta/shared/state"
import {message} from "@agenta/ui/app-message"
import {copyToClipboard} from "@agenta/ui/utils"
import {
    ArchiveIcon,
    ArrowSquareOutIcon,
    ExportIcon,
    LinkSimpleIcon,
    PencilSimpleIcon,
    PushPinIcon,
    PushPinSlashIcon,
    TrashIcon,
} from "@phosphor-icons/react"
import {useQueryClient} from "@tanstack/react-query"
import {useAtomValue, useSetAtom} from "jotai"

import type {SessionMenuEntry} from "./menu"
import {NAMED_SESSION_QUERY_KEYS, withRenamedSession} from "./renameCache"
import {sessionDeleteRequestAtom} from "./SessionDeleteHost"

const tNow = createT(sessionsRowsCatalog)

export interface SessionActionTarget {
    sessionId: string
    /** The owning agent, which is also the chat scope key. Null for a session with no turns —
     * its server state still changes, there is just no local tab cache to keep in step. */
    appId: string | null
    name?: string | null
    archived?: boolean
    /**
     * Sharing (M3): the session's owner, from its row. `null` = ownerless (channel, API key,
     * trigger): today's verbs, no Share. Absent = the host does not know, so today's verbs too.
     */
    ownerUserId?: string | null
}

/** Who the current user is to a session, for the verbs it offers. */
export type SessionMenuAccess = "owner" | "member" | "ownerless"

/**
 * The owner gets every verb plus Share; someone else on an owned session gets Open, Pin and
 * Copy share link only (rename, share, archive and delete are the owner's); an ownerless session,
 * or one whose owner the host does not know, keeps today's verbs without Share.
 */
export const sessionMenuAccess = (
    target: Pick<SessionActionTarget, "ownerUserId">,
    currentUserId: string | null | undefined,
): SessionMenuAccess => {
    if (!target.ownerUserId) return "ownerless"
    return currentUserId && target.ownerUserId === currentUserId ? "owner" : "member"
}

/**
 * A host's optimistic local session cache (the desktop playground's open tabs).
 *
 * Where a session is already in it, the action goes through the host, whose store write is
 * optimistic AND calls the API. Where it isn't — a row on the project-wide list for an agent
 * this browser has never opened — the server call below is made directly. Never both: doing both
 * fires every mutation twice.
 */
export interface SessionLocalCache {
    has: (target: SessionActionTarget) => boolean
    /** Awaited before the lists revalidate: these verbs own the server call for a cached
     * session, and a refetch that overtakes it brings the old row straight back. */
    /**
     * Resolve `false` when the write did not land, so the verb reports it instead of claiming a
     * rename the next list read will undo. `void` is success: a host with no server write.
     */
    rename: (target: SessionActionTarget, title: string) => void | boolean | Promise<boolean | void>
    setArchived: (target: SessionActionTarget) => void | Promise<unknown>
    remove: (target: SessionActionTarget) => void | Promise<unknown>
}

/** A verb that did not land; `retry` runs it again. */
export interface SessionActionFailure {
    verb: "archive" | "unarchive" | "delete"
    retry: () => void
}

const defaultFailure = ({verb}: SessionActionFailure) => {
    switch (verb) {
        case "archive":
            return message.error(tNow("sessions.rows.archiveFailed"))
        case "unarchive":
            return message.error(tNow("sessions.rows.unarchiveFailed"))
        case "delete":
            return message.error(tNow("sessions.rows.deleteFailed"))
    }
}

/** How a "Copy share link" ended. */
export type SessionLinkResult = "copied" | "failed" | "no-link"

const defaultLinkResult = (result: SessionLinkResult) => {
    switch (result) {
        case "copied":
            return message.success(tNow("sessions.rows.linkCopied"))
        case "failed":
            return message.error(tNow("sessions.rows.copyFailed"))
        case "no-link":
            return message.error(tNow("sessions.rows.noLink"))
    }
}

/** Words for a host whose rows are not called sessions (the Builder's chats). */
export interface SessionActionWords {
    deleteTitle: string
    deleteBody: (name: string | null) => string
}

export interface UseSessionActionsOptions {
    /** Shows a failed verb the host's way; the default is a plain error message. */
    onFailed?: (failure: SessionActionFailure) => void
    /** Says how a "Copy share link" ended the host's way; the default is a plain message. */
    onLinkResult?: (result: SessionLinkResult, retry: () => void) => void
    words?: SessionActionWords
    /** Omit on a surface with no local tab cache — every action then goes straight to the server. */
    localCache?: SessionLocalCache
    /**
     * The path a session is linked at, or "" where this app cannot address one. Supplying it adds
     * "Copy share link" to the menu; an app whose sessions have no URL of their own omits it and
     * the entry never appears.
     *
     * A path, not a URL, because the menu asks on every render whether a session can be linked.
     * Keeping that answer pure means it never reads `window` outside the click.
     */
    sharePathFor?: (target: SessionActionTarget) => string
    /**
     * Runs after a session is archived or deleted, before the lists revalidate. A surface whose
     * sessions are routes leaves the one it is on here — the server side is done, and the next
     * list read will no longer carry the row.
     */
    onRemoved?: (target: SessionActionTarget) => void | Promise<unknown>
    /** The signed-in user, to tell the owner of a session from everyone else. */
    currentUserId?: string | null
    /** Opens the Share dialog. Supplying it adds "Share" to the owner's menu. */
    onShare?: (target: SessionActionTarget) => void
}

/**
 * Everything you can do to a session, defined once.
 *
 * Several surfaces act on sessions — the desktop sessions list, the playground's session bar, the
 * mobile lists — and they must not drift into offering different verbs, or the same verb with
 * different effects.
 */
export const useSessionActions = ({
    localCache,
    sharePathFor,
    onRemoved,
    currentUserId,
    onShare,
    onFailed = defaultFailure,
    onLinkResult = defaultLinkResult,
    words,
}: UseSessionActionsOptions = {}) => {
    const queryClient = useQueryClient()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const pinnedIds = useAtomValue(pinnedSessionIdsAtom)
    const togglePin = useSetAtom(toggleSessionPinAtom)
    const unpin = useSetAtom(unpinSessionAtom)
    const askDelete = useSetAtom(sessionDeleteRequestAtom)

    const revalidate = useCallback(() => {
        void queryClient.invalidateQueries({queryKey: ["sessions-page"]})
        void queryClient.invalidateQueries({queryKey: ["session-list"]})
        // The sidebar keeps its own narrower window under its own keys; without these an
        // archive or delete driven from the rail leaves the row sitting there.
        void queryClient.invalidateQueries({queryKey: ["sidebar-sessions"]})
        void queryClient.invalidateQueries({queryKey: ["sidebar-sessions-pinned"]})
        void queryClient.invalidateQueries({queryKey: [PINNED_SUBTREE_QUERY_KEY]})
    }, [queryClient])

    const isCached = useCallback(
        (target: SessionActionTarget) => Boolean(target.appId && localCache?.has(target)),
        [localCache],
    )

    /**
     * Commits a rename: writes to the local cache when the session is open there and to the
     * server otherwise. Every surface renames in place through `useInlineRename`, and they all
     * land here so a rename from any list also retitles an open chat tab.
     */
    const commitRename = useCallback(
        async (target: SessionActionTarget, title: string) => {
            const name = title.trim()
            if (!name) return false
            if (isCached(target)) {
                // The host's write can fail like the direct one below. Dropping its answer
                // reported success, so the row kept the new name until the next list read
                // quietly put the old one back, and the person never learned the rename was
                // lost (#6695).
                if ((await localCache?.rename(target, name)) === false) return false
            } else {
                const ok = await setSessionHeader({
                    sessionId: target.sessionId,
                    projectId,
                    name,
                    // A person typed this one, so the server remembers it as theirs and
                    // refuses an agent rename over it.
                    nameSource: "manual",
                })
                if (!ok) return false
            }
            // Rename is the one verb whose write the list read does not see straight away: the
            // refetch an invalidation kicks off comes back carrying the OLD name and would undo
            // what you just typed, leaving the row stale until the next poll. So patch the cached
            // rows and mark the queries stale WITHOUT refetching — the next poll, focus or mount
            // takes the server's copy once it agrees.
            for (const key of NAMED_SESSION_QUERY_KEYS) {
                queryClient.setQueriesData({queryKey: [key]}, (data: unknown) =>
                    withRenamedSession(data, target.sessionId, name),
                )
                void queryClient.invalidateQueries({queryKey: [key], refetchType: "none"})
            }
            return true
        },
        [isCached, localCache, projectId, queryClient],
    )

    /** What follows an archive or a delete that landed. A pinned row leads every list, so the pin goes. */
    const settleRemoved = useCallback(
        async (target: SessionActionTarget) => {
            unpin(target.sessionId)
            await onRemoved?.(target)
            revalidate()
        },
        [onRemoved, revalidate, unpin],
    )

    const setArchived = useCallback(
        async function archive(target: SessionActionTarget): Promise<void> {
            if (isCached(target)) {
                await localCache?.setArchived(target)
            } else {
                const call = target.archived ? unarchiveSessionRemote : archiveSessionRemote
                const ok = await call({sessionId: target.sessionId, projectId})
                if (!ok) {
                    onFailed({
                        verb: target.archived ? "unarchive" : "archive",
                        retry: () => void archive(target),
                    })
                    return
                }
            }
            if (target.archived) revalidate()
            else await settleRemoved(target)
        },
        [isCached, localCache, onFailed, projectId, revalidate, settleRemoved],
    )

    const remove = useCallback(
        (target: SessionActionTarget) => {
            const deleteNow = async (): Promise<void> => {
                if (isCached(target)) {
                    // Awaited: a refetch before the server call ends would put the row back.
                    await localCache?.remove(target)
                } else {
                    const ok = await deleteSessionRemote({sessionId: target.sessionId, projectId})
                    if (!ok) {
                        onFailed({verb: "delete", retry: () => void deleteNow()})
                        return
                    }
                }
                await settleRemoved(target)
            }
            askDelete({
                title: words?.deleteTitle ?? tNow("sessions.rows.deleteTitle"),
                // Delete is a hard fan-out across turns, streams, interactions and mounts. Say so:
                // archive sits right next to it in the menu and looks like the same kind of verb.
                body: words
                    ? words.deleteBody(target.name?.trim() || null)
                    : tNow("sessions.rows.deleteBody", {
                          name: target.name?.trim() || tNow("sessions.rows.thisSession"),
                      }),
                onDelete: deleteNow,
            })
        },
        [askDelete, isCached, localCache, onFailed, projectId, settleRemoved, words],
    )

    const copyShareLink = useCallback(
        async function copy(target: SessionActionTarget): Promise<void> {
            const retry = () => void copy(target)
            const link = shareUrl(sharePathFor?.(target) ?? "")
            if (!link) return onLinkResult("no-link", retry)
            onLinkResult((await copyToClipboard(link)) ? "copied" : "failed", retry)
        },
        [onLinkResult, sharePathFor],
    )

    const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds])

    /** The one menu every surface renders. `onOpen` is omitted where the session is already open. */
    const menuItems = useCallback(
        (
            target: SessionActionTarget,
            options?: {onOpen?: () => void; openLabel?: string},
        ): SessionMenuEntry[] => {
            const access = sessionMenuAccess(target, currentUserId)
            const open: SessionMenuEntry[] = options?.onOpen
                ? [
                      {
                          key: "open",
                          label: options.openLabel ?? tNow("sessions.rows.open"),
                          icon: <ArrowSquareOutIcon size={14} />,
                          disabled: !target.appId,
                      },
                  ]
                : []
            const pin: SessionMenuEntry = {
                key: "pin",
                label: pinnedSet.has(target.sessionId)
                    ? tNow("sessions.rows.unpin")
                    : tNow("sessions.rows.pin"),
                icon: pinnedSet.has(target.sessionId) ? (
                    <PushPinSlashIcon size={14} />
                ) : (
                    <PushPinIcon size={14} />
                ),
            }
            const copyLink: SessionMenuEntry[] = sharePathFor
                ? [
                      {
                          key: "copy-link",
                          label: tNow("sessions.rows.copyShareLink"),
                          icon: <LinkSimpleIcon size={14} />,
                          disabled: !sharePathFor(target),
                      },
                  ]
                : []
            // Removed, not disabled: these verbs are the owner's (S4).
            if (access === "member")
                return [...open, ...(target.archived ? [] : [pin]), ...copyLink]
            const share: SessionMenuEntry[] =
                access === "owner" && onShare && !target.archived
                    ? [
                          {
                              key: "share",
                              label: tNow("sessions.rows.share"),
                              icon: <ExportIcon size={14} />,
                          },
                      ]
                    : []
            const head: SessionMenuEntry[] = [
                ...open,
                // An archived session is out of the way on purpose: renaming or pinning it would put
                // it back in your face without unarchiving it. Unarchive first, then rename.
                ...(target.archived
                    ? []
                    : [
                          {
                              key: "rename",
                              label: tNow("sessions.rows.rename"),
                              icon: <PencilSimpleIcon size={14} />,
                          },
                          pin,
                          ...share,
                          ...copyLink,
                      ]),
            ]
            const line: SessionMenuEntry = {type: "divider"}
            const archive: SessionMenuEntry = {
                key: "archive",
                label: target.archived
                    ? tNow("sessions.rows.unarchive")
                    : tNow("sessions.rows.archive"),
                icon: <ArchiveIcon size={14} />,
            }
            return [
                ...head,
                // Archive and Delete come last, after a line (ACT-03); Unarchive takes nothing away.
                ...(target.archived ? [archive, line] : [...(head.length ? [line] : []), archive]),
                {
                    key: "delete",
                    label: tNow("sessions.rows.delete"),
                    icon: <TrashIcon size={14} />,
                    danger: true,
                },
            ]
        },
        [currentUserId, onShare, pinnedSet, sharePathFor],
    )

    /**
     * Routes a menu key to its verb.
     *
     * "rename" is the one key this hook cannot finish on its own: the edit happens IN the row, and
     * only the surface knows which row that is. So it travels back out as `onRename`, the same way
     * "open" does. A surface that renders the "rename" entry MUST supply it, or hand the key to a
     * component that starts the edit itself (`SessionsListView`, `SessionRowActions`) — otherwise
     * the entry is dead. It was dead on the chat tab strip and the card lists until now.
     */
    const onMenuClick = useCallback(
        (target: SessionActionTarget, options?: {onOpen?: () => void; onRename?: () => void}) =>
            ({key}: {key: string}) => {
                if (key === "open") options?.onOpen?.()
                if (key === "rename") options?.onRename?.()
                if (key === "pin") togglePin(target.sessionId)
                if (key === "copy-link") void copyShareLink(target)
                if (key === "share") onShare?.(target)
                if (key === "archive") void setArchived(target)
                if (key === "delete") remove(target)
            },
        [copyShareLink, onShare, remove, setArchived, togglePin],
    )

    return {
        commitRename,
        setArchived,
        settleRemoved,
        remove,
        togglePin,
        copyShareLink,
        menuItems,
        onMenuClick,
        pinnedSet,
    }
}
