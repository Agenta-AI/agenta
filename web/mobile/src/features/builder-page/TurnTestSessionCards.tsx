import {useTestSessionCards} from "../chat/testSessionCards"

import {TestSessionMention} from "./TestSessionMention"

/** The test sessions of one turn, as pills: one per `start_session` call matched to its session. */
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
        // The pills the answer does not name; empty (and hidden) when it names them all.
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
            {tests.map((test) => (
                <TestSessionMention
                    key={test.toolCallId}
                    callId={test.toolCallId}
                    status={test.status}
                    session={test.session}
                    agentName={test.agent?.name ?? ""}
                    onView={test.agent ? () => cards.onView(test) : undefined}
                />
            ))}
        </div>
    )
}
