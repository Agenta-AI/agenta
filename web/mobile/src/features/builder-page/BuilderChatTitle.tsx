import {useCallback, useMemo, useRef, useState} from "react"

import type {SessionStream} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {
    InlineRenameInput,
    isMenuDivider,
    useInlineRename,
    useSessionActions,
    type SessionActionFailure,
    type SessionActionTarget,
    type SessionActionWords,
    type SessionLinkResult,
    type SessionMenuEntry,
} from "@agenta/sessions-ui"
import {CaretDownIcon as CaretDown} from "@agenta/ui/icons"
import {usePaneToast} from "@agenta/ui/pane"
import {Button, SkeletonBlock, Spinner} from "@agenta/ui/ui"
import {useRouter} from "next/router"

import {builderChatHref} from "../builder/builderChatHref"
import {SessionRowMenu} from "../sessions/SessionRowMenu"

/** One toast for this chat's failed actions; a later one replaces it. */
const FAILED_TOAST = "builder-chat-action"

/** The verbs that only the owner has: skeletons until the owner is known. */
const OWNER_VERBS: readonly string[] = ["rename", "archive", "delete"]

const withoutOwnerVerbs = (entry: SessionMenuEntry): SessionMenuEntry =>
    isMenuDivider(entry) || !OWNER_VERBS.includes(entry.key)
        ? entry
        : {
              key: entry.key,
              disabled: true,
              icon: <SkeletonBlock shape="mark" className="size-3.5" />,
              label: <SkeletonBlock className="h-3 w-24" />,
          }

/** A saved builder chat's title as a menu trigger, like the session header's agent name (CONS-02). */
export const BuilderChatTitle = ({
    title,
    session,
    sessionId,
    workspaceId,
    projectId,
    userId,
}: {
    title: string
    /** The chat's session row, once read. */
    session: SessionStream | null | undefined
    sessionId: string
    workspaceId: string
    projectId: string
    userId: string | null
}) => {
    const t = useT(sessionsRowsCatalog, builderPageCatalog)
    const toast = usePaneToast(sessionId)
    const router = useRouter()
    const sharePathFor = useCallback(
        ({sessionId: id}: SessionActionTarget) =>
            `${router.basePath}${builderChatHref({workspaceId, projectId, sessionId: id})}`,
        [projectId, router.basePath, workspaceId],
    )
    // Leave only when the removed chat is still the one on screen.
    const onRemoved = useCallback(
        (removed: SessionActionTarget) => {
            if (!window.location.pathname.includes(`/builder/${removed.sessionId}`)) return
            return router.push(`/w/${workspaceId}/p/${projectId}/builder`)
        },
        [projectId, router, workspaceId],
    )
    const showFailure = useCallback(
        (text: string, retry: () => void) =>
            toast.show({
                id: FAILED_TOAST,
                kind: "error",
                text,
                pinned: true,
                action: {
                    label: t("builder.page.retry"),
                    onSelect: () => {
                        toast.dismiss(FAILED_TOAST)
                        retry()
                    },
                },
            }),
        [t, toast],
    )
    const onFailed = useCallback(
        ({verb, retry}: SessionActionFailure) => {
            switch (verb) {
                case "archive":
                    return void showFailure(t("builder.page.archiveFailed"), retry)
                case "unarchive":
                    return void showFailure(t("builder.page.unarchiveFailed"), retry)
                case "delete":
                    return void showFailure(t("builder.page.deleteFailed"), retry)
            }
        },
        [showFailure, t],
    )
    const onLinkResult = useCallback(
        (result: SessionLinkResult) => {
            switch (result) {
                case "copied":
                    return void toast.show({kind: "success", text: t("builder.page.linkCopied")})
                case "failed":
                    return void toast.show({kind: "error", text: t("builder.page.copyFailed")})
                case "no-link":
                    return void toast.show({kind: "info", text: t("builder.page.noLink")})
            }
        },
        [t, toast],
    )
    const words = useMemo<SessionActionWords>(
        () => ({
            deleteTitle: t("builder.page.deleteTitle"),
            deleteBody: (name) =>
                name ? t("builder.page.deleteBody", {name}) : t("builder.page.deleteUnnamed"),
        }),
        [t],
    )
    const actions = useSessionActions({
        sharePathFor,
        onRemoved,
        currentUserId: userId,
        onFailed,
        onLinkResult,
        words,
    })
    const target = useMemo<SessionActionTarget>(
        () => ({
            sessionId,
            // The builder agent: no local tab cache holds it, so every verb goes to the server.
            appId: null,
            name: session?.name ?? null,
            archived: Boolean(session?.archived_at),
            ownerUserId: session?.owner_user_id ?? null,
        }),
        [session, sessionId],
    )
    const {commitRename} = actions
    // The new name shows at once, and goes back when the rename fails.
    const [savingName, setSavingName] = useState<string | null>(null)
    const saveName = useCallback(
        async (name: string): Promise<boolean> => {
            setSavingName(name)
            const ok = await commitRename(target, name).catch(() => false)
            setSavingName(null)
            if (!ok) showFailure(t("builder.page.renameFailed"), () => void saveName(name))
            return ok
        },
        [commitRename, showFailure, t, target],
    )
    const menuRef = useRef<HTMLButtonElement>(null)
    const rename = useInlineRename({
        current: session?.name,
        onCommit: saveName,
        errorText: null,
        returnFocusRef: menuRef,
    })
    const shownTitle = savingName ?? title
    const entries = actions.menuItems(target)
    const actionsLabel = t("sessions.rows.actionsFor", {name: shownTitle})

    return (
        <>
            {rename.renaming ? (
                <InlineRenameInput
                    rename={rename}
                    ariaLabel={t("builder.page.chatName")}
                    className="box-border h-8 min-w-0 max-w-80 flex-1 rounded-md border border-solid border-border bg-background px-2 text-label text-foreground outline-none [font-family:inherit] focus-ring-field"
                />
            ) : (
                <SessionRowMenu
                    triggerRef={menuRef}
                    entries={session ? entries : entries.map(withoutOwnerVerbs)}
                    // "Rename" mounts the input once the menu has closed (the menu's deferred select).
                    onSelect={(key) =>
                        key === "rename" ? rename.start : actions.onMenuClick(target)({key})
                    }
                    label={shownTitle}
                    align="start"
                    trigger={
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-label={actionsLabel}
                            className="min-w-0 shrink gap-1.5 px-2 text-foreground"
                        >
                            <span className="truncate">{shownTitle}</span>
                            {savingName ? <Spinner className="size-3 shrink-0" /> : null}
                            <CaretDown
                                aria-hidden
                                className="ag-caret size-3.5 shrink-0 text-muted-foreground"
                            />
                        </Button>
                    }
                />
            )}
            {/* The title is as wide as its name; the header's buttons stay at the end. */}
            <div className="flex-1" />
        </>
    )
}
