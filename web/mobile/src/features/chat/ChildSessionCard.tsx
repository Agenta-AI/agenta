import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import {sessionRowVm} from "@agenta/sessions/row"
import {CaretRight, Chats, CheckCircle, WarningCircle} from "@phosphor-icons/react"

import type {ChildSessionCardStatus} from "./childSessions"

const STATUS_KEYS = {
    started: "chat.mobileTurn.childSessionStarted",
    waiting: "chat.mobileTurn.childSessionWaiting",
    replied: "chat.mobileTurn.childSessionReplied",
    failed: "chat.mobileTurn.childSessionFailed",
    stopped: "chat.mobileTurn.childSessionStopped",
} as const satisfies Record<ChildSessionCardStatus, string>

const STATUS_ICONS: Partial<Record<ChildSessionCardStatus, ReactNode>> = {
    replied: <CheckCircle size={14} aria-hidden />,
    failed: <WarningCircle size={14} aria-hidden />,
}

/** A session the agent started, as one quiet row: name, agent, what the parent knows of it. */
export const ChildSessionCard = ({
    session,
    agentName,
    status,
    onOpen,
}: {
    session: Parameters<typeof sessionRowVm>[0]
    agentName: string
    status: ChildSessionCardStatus
    /** Absent when the session cannot be opened here. */
    onOpen?: () => void
}) => {
    const t = useT(chatMobileTurnCatalog)
    const name = sessionRowVm(session, {pinned: false, pending: undefined}).title
    return (
        <button
            type="button"
            onClick={onOpen}
            disabled={!onOpen}
            aria-label={t("chat.mobileTurn.childSessionOpen", {name})}
            title={name}
            className="focus-ring flex h-11 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border-0 bg-secondary px-3 text-left text-label transition-colors hover:bg-accent disabled:cursor-default disabled:hover:bg-secondary"
        >
            <Chats size={16} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate font-medium text-foreground">{name}</span>
                {agentName ? (
                    <span className="min-w-0 shrink truncate text-muted-foreground">
                        · {agentName}
                    </span>
                ) : null}
            </span>
            <span
                className={`flex shrink-0 items-center gap-1 ${
                    status === "failed" ? "text-destructive" : "text-muted-foreground"
                }`}
            >
                {STATUS_ICONS[status]}
                {t(STATUS_KEYS[status])}
            </span>
            {onOpen ? (
                <CaretRight size={12} aria-hidden className="shrink-0 text-muted-foreground" />
            ) : null}
        </button>
    )
}
