import {useT} from "@agenta/i18n"
import chatQueuedMessagesDockCatalog from "@agenta/i18n/catalogs/chat.queuedMessagesDock"
import {SkeletonBlock} from "@agenta/ui/ui"
import {Chats} from "@phosphor-icons/react"

import {useChildSessionCards} from "./childSessionCards"
import {ChildSessionCard} from "./ChildSessionCard"
import {childSessionCardStatus, startSessionCallIds} from "./childSessions"

/** The sessions one turn started, as cards: one per `start_session` call matched to its session. */
export const TurnChildSessionCards = ({parts}: {parts: readonly unknown[] | undefined}) => {
    const cards = useChildSessionCards()
    const tDock = useT(chatQueuedMessagesDockCatalog)
    const callIds = cards && parts ? startSessionCallIds(parts) : []
    if (!cards || !callIds.length) return null

    // Before the first read answers, a placeholder per call; after a failed one, a quiet row.
    if (cards.loadState !== "ready") {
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
                                {tDock("chat.queuedMessagesDock.childUpdateFrom")}
                            </span>
                        </div>
                    ),
                )}
            </div>
        )
    }

    const shown = new Set<string>()
    const tests = callIds.flatMap((callId) => {
        const test = cards.byCallId.get(callId)
        // One session has one card, also when a call shows up twice in the parts.
        if (!test || shown.has(test.session.session_id)) return []
        shown.add(test.session.session_id)
        return [test]
    })
    if (!tests.length) return null
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {tests.map((test) => (
                <ChildSessionCard
                    key={test.toolCallId}
                    session={test.session}
                    agentName={test.agent?.name ?? ""}
                    status={childSessionCardStatus(test)}
                    onOpen={test.agent ? () => cards.onView(test) : undefined}
                />
            ))}
        </div>
    )
}
