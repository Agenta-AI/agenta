import type {TurnViewModel} from "@agenta/chat/model"
import {describe, expect, it} from "vitest"

import {REPLY_FAILED_TEXT} from "@/features/embed/embedConversationModel"
import {visitorTurn} from "@/features/embed/visitorTurn"

const turn = (status: object, items: object[] = []) =>
    ({
        items,
        status: {showError: false, errorText: null, errorCode: null, ...status},
    }) as never as TurnViewModel

describe("visitorTurn", () => {
    it("hides the run's own error", () => {
        const seen = visitorTurn(
            turn({showError: true, errorText: "OPENAI_KEY is not set", errorCode: "no_key"}),
        )
        expect(seen.status.errorText).toBe(REPLY_FAILED_TEXT)
        expect(seen.status.errorCode).toBeNull()
    })

    it("hides the names of the agent's servers", () => {
        const text = {kind: "part"}
        const seen = visitorTurn(turn({}, [{kind: "mcpNotice", notice: "billing-db"}, text]))
        expect(seen.items).toEqual([text])
    })

    it("gives a finished turn back as the same one, so it is not drawn again", () => {
        const failed = turn({showError: true, errorText: "boom"})
        expect(visitorTurn(failed)).toBe(visitorTurn(failed))
    })
})
