import {useCallback} from "react"

import {
    archiveSessionRemote,
    setSessionHeader,
    unarchiveSessionRemote,
} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {
    SidebarMenuGroups,
    SidebarSession,
    SidebarSessionItem,
} from "@agenta/navigation/sidebar"
import {sidebarToastAtom} from "@agenta/navigation-ui/sidebar"
import {shareUrl} from "@agenta/sessions/link"
import {toggleSessionPinAtom, unpinSessionAtom} from "@agenta/sessions/state"
import {NAMED_SESSION_QUERY_KEYS, sessionMenuAccess, withRenamedSession} from "@agenta/sessions-ui"
import {userAtom} from "@agenta/shared/state"
import {copyToClipboard} from "@agenta/ui/utils"
import {
    ArchiveIcon,
    ArrowCounterClockwiseIcon,
    LinkSimpleIcon,
    PencilSimpleIcon,
    PushPinIcon,
    PushPinSlashIcon,
    ShareNetworkIcon,
    TrashIcon,
} from "@phosphor-icons/react"
import {useQueryClient} from "@tanstack/react-query"
import {useAtomValue, useSetAtom} from "jotai"
import {useRouter} from "next/router"

import {shareDialogRequestAtom} from "../chat/shareDialogState"

import {deleteSessionRequestAtom} from "./deleteSession"
import type {SidebarPlace} from "./place"
import {sessionPath} from "./sessionPath"
import {useSessionRemoved} from "./useSessionRemoved"

/** What a person can do to a session from its row: the menu, and a rename in place. */
export const useSessionVerbs = ({workspaceId, projectId, projectURL}: SidebarPlace) => {
    const t = useT(sidebarCatalog)
    const {basePath} = useRouter()
    const queryClient = useQueryClient()
    const userId = useAtomValue(userAtom)?.id
    const togglePin = useSetAtom(toggleSessionPinAtom)
    const unpin = useSetAtom(unpinSessionAtom)
    const setToast = useSetAtom(sidebarToastAtom)
    const openShare = useSetAtom(shareDialogRequestAtom)
    const requestDelete = useSetAtom(deleteSessionRequestAtom)
    const {leave, refresh} = useSessionRemoved(projectURL)

    const rename = useCallback(
        async (session: SidebarSession, name: string): Promise<boolean> => {
            const {sessionId} = session
            const saved = await setSessionHeader({
                sessionId,
                projectId,
                name,
                nameSource: "manual",
            }).catch(() => null)
            if (!saved) {
                setToast({
                    kind: "failed",
                    text: t("sidebar.failed.rename"),
                    onRetry: () => void rename(session, name),
                })
                return false
            }
            // The list still answers the old name for a moment: write the new one and wait for
            // the next poll.
            for (const key of NAMED_SESSION_QUERY_KEYS) {
                queryClient.setQueriesData({queryKey: [key]}, (data: unknown) =>
                    withRenamedSession(data, sessionId, name),
                )
                void queryClient.invalidateQueries({queryKey: [key], refetchType: "none"})
            }
            return true
        },
        [projectId, queryClient, setToast, t],
    )

    const setArchived = useCallback(
        async (session: SidebarSession, archived: boolean): Promise<void> => {
            const call = archived ? archiveSessionRemote : unarchiveSessionRemote
            const done = await call({sessionId: session.sessionId, projectId}).catch(() => null)
            if (!done) {
                setToast({
                    kind: "failed",
                    text: t(archived ? "sidebar.failed.archive" : "sidebar.failed.unarchive"),
                    onRetry: () => void setArchived(session, archived),
                })
                return
            }
            if (archived) {
                unpin(session.sessionId)
                await leave(session)
            }
            refresh()
        },
        [leave, projectId, refresh, setToast, t, unpin],
    )

    const copyLink = useCallback(
        async (session: SidebarSession): Promise<void> => {
            const link = shareUrl(`${basePath}${sessionPath(projectURL, session)}`)
            if (link && (await copyToClipboard(link)))
                setToast({kind: "note", text: t("sidebar.linkCopied")})
            else
                setToast({
                    kind: "failed",
                    text: t("sidebar.failed.copyLink"),
                    onRetry: () => void copyLink(session),
                })
        },
        [basePath, projectURL, setToast, t],
    )

    return useCallback(
        (session: SidebarSession, title: string): Pick<SidebarSessionItem, "menu" | "onRename"> => {
            const {sessionId, archived, pinned} = session
            const access = sessionMenuAccess(session, userId)
            // A person may change their own sessions, and the ones no person owns.
            const mayChange = access !== "member"
            const menu = (): SidebarMenuGroups => {
                const link = {
                    key: "copy-link",
                    label: t("sidebar.menu.copyLink"),
                    icon: <LinkSimpleIcon size={16} />,
                    onSelect: () => void copyLink(session),
                }
                const share = {
                    key: "share",
                    label: t("sidebar.menu.share"),
                    icon: <ShareNetworkIcon size={16} />,
                    onSelect: () =>
                        openShare({
                            sessionId,
                            sessionName: session.name ?? "",
                            workspaceId,
                            projectId,
                            agentId: session.agentId,
                        }),
                }
                const pin = {
                    key: "pin",
                    label: t(pinned ? "sidebar.menu.unpin" : "sidebar.menu.pin"),
                    icon: pinned ? <PushPinSlashIcon size={16} /> : <PushPinIcon size={16} />,
                    onSelect: () => togglePin(sessionId),
                }
                const remove = {
                    key: "delete",
                    label: t("sidebar.menu.delete"),
                    icon: <TrashIcon size={16} />,
                    danger: true,
                    onSelect: () => requestDelete({session, title}),
                }
                if (archived)
                    return [
                        pinned ? [pin, link] : [link],
                        mayChange
                            ? [
                                  {
                                      key: "unarchive",
                                      label: t("sidebar.menu.unarchive"),
                                      icon: <ArrowCounterClockwiseIcon size={16} />,
                                      onSelect: () => void setArchived(session, false),
                                  },
                                  remove,
                              ]
                            : [],
                    ]
                if (!mayChange) return [[pin, link]]
                return [
                    [
                        {
                            key: "rename",
                            label: t("sidebar.menu.rename"),
                            icon: <PencilSimpleIcon size={16} />,
                            // The row opens its own field.
                            onSelect: () => undefined,
                        },
                        pin,
                    ],
                    access === "owner" ? [share, link] : [link],
                    [
                        {
                            key: "archive",
                            label: t("sidebar.menu.archive"),
                            icon: <ArchiveIcon size={16} />,
                            onSelect: () => void setArchived(session, true),
                        },
                        remove,
                    ],
                ]
            }
            return {
                menu,
                onRename: mayChange && !archived ? (name) => rename(session, name) : undefined,
            }
        },
        [
            copyLink,
            openShare,
            projectId,
            rename,
            requestDelete,
            setArchived,
            t,
            togglePin,
            userId,
            workspaceId,
        ],
    )
}
