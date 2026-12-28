import {describe, expect, it, vi} from "vitest"

import {
    conversationRun,
    runningByNewerRead,
    type ConversationFacts,
} from "@/features/chat/conversationRun"

const onRetryStop = vi.fn()
const run = (facts: Partial<ConversationFacts>) =>
    conversationRun({
        heldBy: null,
        leaving: false,
        stopping: false,
        steering: false,
        stopFailure: null,
        onRetryStop,
        connectionLost: false,
        waiting: false,
        working: false,
        checking: false,
        here: true,
        ...facts,
    })

describe("conversationRun: the facts that apply, in order", () => {
    it.each<[string, Partial<ConversationFacts>, object]>([
        ["run-done", {}, {kind: "idle"}],
        ["the server has not said if a run goes on", {checking: true}, {kind: "checking"}],
        [
            "run-tail while still checking",
            {checking: true, working: true},
            {kind: "running", elsewhere: false},
        ],
        [
            "sm-waits",
            {heldBy: "model_setup", working: true},
            {kind: "held", wait: {on: "model_setup"}},
        ],
        ["sm-sending", {leaving: true}, {kind: "running", elsewhere: false}],
        ["run-tail", {working: true}, {kind: "running", elsewhere: false}],
        [
            "st-sending: a message you sent ends the run",
            {steering: true, working: true},
            {kind: "stopping", forMessage: true},
        ],
        ["a message for a run that ended starts the next one", {steering: true}, {kind: "idle"}],
        ["run-elsewhere", {working: true, here: false}, {kind: "running", elsewhere: true}],
        ["run-waiting", {working: true, waiting: true}, {kind: "waiting"}],
        ["run-stopping", {working: true, waiting: true, stopping: true}, {kind: "stopping"}],
        [
            "ro-reconnecting",
            {connectionLost: true, waiting: true},
            {kind: "reconnecting", running: true},
        ],
        ["a stop that failed on a run that is over", {stopFailure: "unanswered"}, {kind: "idle"}],
    ])("%s", (_id, facts, expected) => {
        expect(run(facts)).toEqual(expected)
    })

    it("err-stop-failed can be tried again, unless a newer run took its place", () => {
        expect(run({working: true, stopFailure: "unanswered"})).toMatchObject({
            kind: "stop_failed",
            failure: {what: "stop", onRetry: onRetryStop},
        })
        const newer = run({working: true, stopFailure: "newer_run"})
        expect(newer.kind === "stop_failed" && newer.failure.onRetry).toBeUndefined()
    })
})

describe("run-elsewhere: a replay reads the list and the session's own row", () => {
    it.each([
        ["a stale list, then a row that knows the run", false, 1, true, 2, true],
        ["a row that is older than the list", true, 2, false, 1, true],
        ["a run that ended after the row was read", false, 2, true, 1, false],
    ])("%s", (_case, list, listAt, row, rowAt, expected) => {
        expect(
            runningByNewerRead({
                list: {running: list, readAt: listAt},
                row: {running: row, readAt: rowAt},
            }),
        ).toBe(expected)
    })
})
