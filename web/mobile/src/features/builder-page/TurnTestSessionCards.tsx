import {useTestSessionCards} from "../chat/testSessionCards"

import {TestSessionCard} from "./TestSessionCard"

/** The test session cards of one turn: one per `start_session` call matched to its session. */
export const TurnTestSessionCards = ({parts}: {parts: readonly unknown[] | undefined}) => {
    const cards = useTestSessionCards()
    if (!cards?.byCallId.size || !parts) return null
    const shown = new Set<string>()
    const tests = parts.flatMap((part) => {
        const callId = (part as {toolCallId?: unknown}).toolCallId
        const test = typeof callId === "string" ? cards.byCallId.get(callId) : undefined
        // One session has one card, also when a call shows up twice in the parts.
        if (!test || shown.has(test.session.session_id)) return []
        shown.add(test.session.session_id)
        return [test]
    })
    if (!tests.length) return null
    return (
        <div className="flex min-w-0 flex-col gap-3">
            {tests.map((test) => (
                <TestSessionCard
                    key={test.toolCallId}
                    status={test.status}
                    session={test.session}
                    agentName={test.agent?.name ?? ""}
                    onView={test.agent ? () => cards.onView(test) : undefined}
                />
            ))}
        </div>
    )
}
