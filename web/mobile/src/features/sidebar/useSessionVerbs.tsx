import {useCallback} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {
    SidebarMenuGroups,
    SidebarSession,
    SidebarSessionItem,
} from "@agenta/navigation/sidebar"
import {sidebarToastAtom} from "@agenta/navigation-ui/sidebar"
import {
    sessionMenuAccess,
    useSessionActions,
    type SessionActionFailure,
    type SessionActionTarget,
    type SessionLinkResult,
} from "@agenta/sessions-ui"
import {userAtom} from "@agenta/shared/state"
import {PencilSimpleIcon, PushPinIcon, PushPinSlashIcon, TrashIcon} from "@agenta/ui/icons"
import {ArchiveIcon, LinkSimpleIcon, UsersThreeIcon} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"
import {useRouter} from "next/router"

import {shareDialogRequestAtom} from "../chat/shareDialogState"
import {useLeaveSession} from "../chat/useLeaveSession"

import {deleteSessionRequestAtom} from "./deleteSession"
import type {SidebarPlace} from "./place"
import {sessionPath} from "./sessionPath"

/** What a person can do to a session from its row: the menu, and a rename in place. */
export const useSessionVerbs = ({workspaceId, projectId, projectURL}: SidebarPlace) => {
    const t = useT(sidebarCatalog)
    const {basePath} = useRouter()
    const userId = useAtomValue(userAtom)?.id
    const setToast = useSetAtom(sidebarToastAtom)
    const openShare = useSetAtom(shareDialogRequestAtom)
    const requestDelete = useSetAtom(deleteSessionRequestAtom)

    const fail = useCallback(
        (verb: "rename" | "archive" | "unarchive" | "delete" | "copyLink", onRetry: () => void) =>
            setToast({kind: "failed", text: t(`sidebar.failed.${verb}`), onRetry}),
        [setToast, t],
    )
    const {commitRename, setArchived, togglePin, copyShareLink} = useSessionActions({
        onRemoved: useLeaveSession(projectURL),
        onFailed: useCallback(({verb, retry}: SessionActionFailure) => fail(verb, retry), [fail]),
        onLinkResult: useCallback(
            (result: SessionLinkResult, retry: () => void) =>
                result === "copied"
                    ? setToast({kind: "note", text: t("sidebar.linkCopied")})
                    : fail("copyLink", retry),
            [fail, setToast, t],
        ),
        sharePathFor: useCallback(
            ({sessionId, appId}: SessionActionTarget) =>
                `${basePath}${sessionPath(projectURL, {sessionId, agentId: appId})}`,
            [basePath, projectURL],
        ),
    })
    const rename = useCallback(
        async (target: SessionActionTarget, name: string): Promise<boolean> => {
            const saved = await commitRename(target, name)
            if (!saved) fail("rename", () => void rename(target, name))
            return saved
        },
        [commitRename, fail],
    )

    return useCallback(
        (session: SidebarSession, title: string): Pick<SidebarSessionItem, "menu" | "onRename"> => {
            const {sessionId, archived, pinned} = session
            const target = {sessionId, archived, appId: session.agentId}
            const access = sessionMenuAccess(session, userId)
            // A person may change their own sessions, and the ones no person owns.
            const mayChange = access !== "member"
            const menu = (): SidebarMenuGroups => {
                const link = {
                    key: "copy-link",
                    label: t("sidebar.menu.copyLink"),
                    icon: <LinkSimpleIcon size={16} />,
                    onSelect: () => void copyShareLink(target),
                }
                const share = {
                    key: "share",
                    label: t("sidebar.menu.share"),
                    icon: <UsersThreeIcon size={16} />,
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
                                      icon: <ArchiveIcon size={16} />,
                                      onSelect: () => void setArchived(target),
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
                            onSelect: () => void setArchived(target),
                        },
                        remove,
                    ],
                ]
            }
            return {
                menu,
                onRename: mayChange && !archived ? (name) => rename(target, name) : undefined,
            }
        },
        [
            copyShareLink,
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
