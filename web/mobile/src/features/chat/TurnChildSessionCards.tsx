import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import {SkeletonBlock} from "@agenta/ui/ui"
import {Chats} from "@phosphor-icons/react"

import {ChildSessionCard} from "./ChildSessionCard"
import {useChildSessionCards} from "./childSessionCards"
import {childSessionCardStatus, startSessionCallIds} from "./childSessions"

/** The sessions one turn started, as cards: one per `start_session` call matched to its session. */
export const TurnChildSessionCards = ({parts}: {parts: readonly unknown[] | undefined}) => {
    const cards = useChildSessionCards()
    const t = useT(chatMobileTurnCatalog)
    if (!cards || !parts) return null

    // Before the first read answers, a placeholder per call; after a failed one, a quiet row.
    if (cards.loadState !== "ready") {
        const callIds = startSessionCallIds(parts)
        if (!callIds.length) return null
        return (
            <div className="flex min-w-0 flex-col gap-2">
                {callIds.map((callId) =>
                    cards.loadState === "loading" ? (
                        <SkeletonBlock
                            key={callId}
                            shape="soft"
                            className="h-11 w-full"
                            aria-hidden
                        />
                    ) : (
                        <div
                            key={callId}
                            className="flex h-11 min-w-0 items-center gap-2.5 rounded-lg bg-secondary px-3 text-label text-muted-foreground"
                        >
                            <Chats size={16} aria-hidden className="shrink-0" />
                            <span className="truncate">
                                {t("chat.mobileTurn.childSessionUnavailable")}
                            </span>
                        </div>
                    ),
                )}
            </div>
        )
    }

    const shown = new Set<string>()
    const children = parts.flatMap((part) => {
        const callId = (part as {toolCallId?: unknown}).toolCallId
        const child = typeof callId === "string" ? cards.byCallId.get(callId) : undefined
        // One session has one card, also when a call shows up twice in the parts.
        if (!child || shown.has(child.session.session_id)) return []
        shown.add(child.session.session_id)
        return [child]
    })
    if (!children.length) return null
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {children.map((child) => (
                <ChildSessionCard
                    key={child.toolCallId}
                    session={child.session}
                    agentName={child.agent?.name ?? ""}
                    status={childSessionCardStatus(child)}
                    onOpen={child.agent ? () => cards.onView(child) : undefined}
                />
            ))}
        </div>
    )
}
