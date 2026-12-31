import {
    DEFAULT_RUN_LIST_VIEW,
    deriveRunList,
    runGroups,
    runFailureReason,
    runOutcomeLabel,
    runSessionId,
} from "@agenta/automation-ui"
import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {describe, expect, it} from "vitest"

const delivery = (message: string, code: string): TriggerDelivery =>
    ({
        id: `${message}-${code}`,
        status: {message, code},
        data: {session_id: "session-1", error: "connection refused"},
    }) as unknown as TriggerDelivery

describe("a run that waits for its next try", () => {
    const waiting = delivery("retrying", "500")

    it("reads as a new try, not as a failure", () => {
        expect(runOutcomeLabel(waiting)).toBe("Trying again")
    })

    it("has no conversation, because the agent did not start", () => {
        expect(runSessionId(waiting)).toBeNull()
    })

    it("is listed with the running ones", () => {
        const runs = [waiting, delivery("failed", "500")]
        expect(deriveRunList(runs, {...DEFAULT_RUN_LIST_VIEW, status: "pending"})).toEqual([
            waiting,
        ])
    })
})

describe("a run whose start answer was lost", () => {
    const unconfirmed = delivery("failed", "504")

    it("says that the agent may have run", () => {
        expect(runOutcomeLabel(unconfirmed)).toBe("May have run")
        expect(runOutcomeLabel(delivery("failed", "500"))).toBe("Failed")
    })

    it("has its own group beside the failed runs", () => {
        const groups = runGroups([unconfirmed, delivery("failed", "500")], "status")
        expect(groups.map((group) => group.label)).toEqual(["May have run", "Failed"])
    })

    it("opens the session and leaves the technical detail out", () => {
        expect(runSessionId(unconfirmed)).toBe("session-1")
        expect(runFailureReason(unconfirmed)).toBe(
            "We lost contact while the agent was starting, so it may have run. Check its work before you run it again.",
        )
    })
})
