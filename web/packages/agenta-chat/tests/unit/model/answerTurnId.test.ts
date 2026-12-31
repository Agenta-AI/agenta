import type {UIMessage} from "ai"
import {describe, expect, it} from "vitest"

import {
    buildTurnViewModels,
    createExecutedToolIdentityCache,
    getAnswerTurnId,
} from "../../../src/model/turnViewModel"

const user = (id: string, turnId?: string): UIMessage =>
    ({
        id,
        role: "user",
        parts: [{type: "text", text: "Add a tool"}],
        ...(turnId ? {metadata: {turnId}} : {}),
    }) as UIMessage

const answer = (id: string, {turnId, gated = false}: {turnId?: string; gated?: boolean}) =>
    ({
        id,
        role: "assistant",
        parts: [
            ...(gated
                ? [
                      {
                          type: "tool-commit",
                          toolCallId: "c1",
                          state: "output-available",
                          input: {},
                          output: {},
                          approval: {id: "a1", approved: true},
                      },
                  ]
                : []),
            {type: "text", text: "Done."},
        ],
        ...(turnId ? {metadata: {turnId}} : {}),
    }) as unknown as UIMessage

const answerTurn = (messages: UIMessage[]) =>
    buildTurnViewModels(messages, {
        busy: false,
        executedFor: createExecutedToolIdentityCache(),
    }).at(-1)!

describe("getAnswerTurnId", () => {
    it("takes the user message's turn id on a reloaded turn", () => {
        const turn = answerTurn([user("u1", "turn-1"), answer("a1", {})])
        expect(getAnswerTurnId(turn)).toBe("turn-1")
    })

    it("prefers the user message's id over a live id after a resume", () => {
        const turn = answerTurn([
            user("u1", "turn-1"),
            answer("a1", {turnId: "execution-2", gated: true}),
        ])
        expect(getAnswerTurnId(turn)).toBe("turn-1")
    })

    it("takes the live answer's id on a fresh live turn", () => {
        const turn = answerTurn([user("u1"), answer("a1", {turnId: "turn-1"})])
        expect(getAnswerTurnId(turn)).toBe("turn-1")
    })

    it("gives no id on a live turn that resumed after an approval", () => {
        const turn = answerTurn([user("u1"), answer("a1", {turnId: "execution-2", gated: true})])
        expect(getAnswerTurnId(turn)).toBeNull()
    })

    it("gives no id for a user turn", () => {
        const [turn] = buildTurnViewModels([user("u1", "turn-1")], {
            busy: false,
            executedFor: createExecutedToolIdentityCache(),
        })
        expect(getAnswerTurnId(turn)).toBeNull()
    })
})
