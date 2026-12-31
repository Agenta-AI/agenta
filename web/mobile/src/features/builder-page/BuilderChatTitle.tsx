import {useCallback, useMemo} from "react"

import type {SessionStream} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {
    InlineRenameInput,
    useInlineRename,
    useSessionActions,
    type SessionActionTarget,
} from "@agenta/sessions-ui"
import {Button} from "@agenta/ui/ui"
import {CaretDown} from "@phosphor-icons/react"
import {useRouter} from "next/router"

import {builderChatHref} from "../builder/builderChatHref"
import {SessionRowMenu} from "../sessions/SessionRowMenu"

// The session header's agent name: the kit small button text, medium weight.
const titleClass = "min-w-0 flex-1 truncate text-label text-foreground"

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
    const t = useT(sessionsRowsCatalog)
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
    const actions = useSessionActions({sharePathFor, onRemoved, currentUserId: userId})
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
    const rename = useInlineRename({
        current: session?.name,
        onCommit: (name) => commitRename(target, name),
    })
    const actionsLabel = t("sessions.rows.actionsFor", {name: title})

    return (
        <>
            {rename.renaming ? (
                <InlineRenameInput
                    rename={rename}
                    ariaLabel={t("sessions.rows.sessionName")}
                    className={`${titleClass} rounded-md border border-solid border-border bg-background px-1.5 py-0.5`}
                />
            ) : (
                <SessionRowMenu
                    entries={actions.menuItems(target)}
                    // "Rename" mounts the input once the menu has closed (the menu's deferred select).
                    onSelect={(key) =>
                        key === "rename" ? rename.start : actions.onMenuClick(target)({key})
                    }
                    label={title}
                    align="start"
                    trigger={
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-label={actionsLabel}
                            className="min-w-0 shrink gap-1.5 px-2 text-foreground"
                        >
                            <span className="truncate">{title}</span>
                            <CaretDown
                                aria-hidden
                                className="ag-caret size-3.5 shrink-0 text-muted-foreground"
                            />
                        </Button>
                    }
                />
            )}
            {/* The title is as wide as its name; the header's buttons stay at the end. */}
            {rename.renaming ? null : <div className="flex-1" />}
        </>
    )
}
