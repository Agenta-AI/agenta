import type {ComponentType} from "react"

import {useT} from "@agenta/i18n"
import chatQueuedMessagesDockCatalog from "@agenta/i18n/catalogs/chat.queuedMessagesDock"
import {cn, LIFT} from "@agenta/ui/styles"
import {ArrowBendDownRight} from "@phosphor-icons/react"

import type {ChildUpdate, ChildUpdateStatus} from "../assets/childUpdate"

/** One key per status, so each label is a whole phrase in every language. */
const CHILD_UPDATE_STATUS_KEYS = {
    running: "chat.queuedMessagesDock.childUpdateRunning",
    paused: "chat.queuedMessagesDock.childUpdatePaused",
    completed: "chat.queuedMessagesDock.childUpdateCompleted",
    failed: "chat.queuedMessagesDock.childUpdateFailed",
    cancelled: "chat.queuedMessagesDock.childUpdateCancelled",
    lost: "chat.queuedMessagesDock.childUpdateLost",
} as const satisfies Record<ChildUpdateStatus, string>

/** What another session did, as a line and not as a person's message. The queue shows it too. */
export const ChildUpdateLine = ({
    update,
    SessionLink,
}: {
    update: ChildUpdate | undefined
    /** Names the session and links it; without one the line only says where the update is from. */
    SessionLink?: ComponentType<{sessionId: string}>
}) => {
    const t = useT(chatQueuedMessagesDockCatalog)
    const from = t("chat.queuedMessagesDock.childUpdateFrom")
    const link = update && SessionLink ? <SessionLink sessionId={update.sessionId} /> : null
    return (
        <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
            {/* Labelled only beside the link; without one, the text says the same. */}
            <ArrowBendDownRight
                size={12}
                {...(link ? {role: "img", "aria-label": from} : {"aria-hidden": true})}
                className="shrink-0"
            />
            <span className={cn("min-w-0 truncate text-foreground", LIFT.meta)}>
                {link ?? from}
            </span>
            {update?.status ? (
                <span className={cn("shrink-0", LIFT.meta)}>
                    {t(CHILD_UPDATE_STATUS_KEYS[update.status])}
                </span>
            ) : null}
        </span>
    )
}
