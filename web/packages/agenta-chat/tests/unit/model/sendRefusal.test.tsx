/**
 * A refused send has to say why it was refused.
 *
 * The invoke lane answers a refusal with HTTP 422 and a typed envelope. Before this, the send
 * path cancelled that body and threw the status number, so the composer could only say the
 * message had not gone — the reason ("no model provider is configured", and what to do about it)
 * never reached the screen on either app.
 */
import {describe, expect, it} from "vitest"

import {
    readSendRefusal,
    sendFailureReason,
    SendRefusedError,
    TRANSPORT_ERROR_MESSAGE,
} from "../../../src/model/error"

const reasonOf = (refusal: SendRefusedError) => refusal.statedReason

/** The envelope the SDK normalizer answers with, stacktrace and all. */
const sdkEnvelope = (message: string, failureCode?: string) =>
    JSON.stringify({
        session_id: "c0432835345f4ef6b1350ba5a807c5e5",
        trace_id: "2ed3f54e237cece980395e051e7a97ac",
        status: {
            code: 422,
            message,
            type: "https://agenta.ai/docs/errors#v1:sdk:unknown-workflow-invoke-error",
            stacktrace: ["Traceback (most recent call last):\n", "  File ...\n"],
            ...(failureCode ? {failure_code: failureCode} : {}),
        },
    })

describe("readSendRefusal", () => {
    it("states the message from a 422 the SDK normalizer refused with", () => {
        const refusal = readSendRefusal(
            422,
            sdkEnvelope("LLM endpoint not found: custom/absent-gw", "gateway_endpoint_missing"),
        )
        expect(refusal).toBeInstanceOf(SendRefusedError)
        expect(refusal.statedReason).toBe("LLM endpoint not found: custom/absent-gw")
        expect(refusal.refusalCode).toBe("gateway_endpoint_missing")
        expect(refusal.status).toBe(422)
    })

    it("never passes the stacktrace on as the reason", () => {
        expect(reasonOf(readSendRefusal(422, sdkEnvelope("Refused.")))).toBe("Refused.")
    })

    it("appends the next step when the refusal named one", () => {
        const body = JSON.stringify({
            detail: {
                code: "secret_missing",
                message: "No project secret for provider:openai.",
                next_step: "Add a model provider on the AI providers page.",
            },
        })
        expect(reasonOf(readSendRefusal(422, body))).toBe(
            "No project secret for provider:openai. Add a model provider on the AI providers page.",
        )
    })

    it("reads a plain-string detail and a JSON-RPC refusal the same way", () => {
        expect(
            reasonOf(readSendRefusal(422, JSON.stringify({detail: "Endpoint is inactive."}))),
        ).toBe("Endpoint is inactive.")
        expect(
            reasonOf(
                readSendRefusal(
                    422,
                    JSON.stringify({error: {code: -32001, message: "Tool refused."}}),
                ),
            ),
        ).toBe("Tool refused.")
    })

    it("strips the runner's machine-addressed code marker", () => {
        const body = JSON.stringify({
            detail: {message: "This connection needs authorization. ⟦agenta_code:auth_required⟧"},
        })
        const refusal = readSendRefusal(422, body)
        expect(refusal.statedReason).toBe("This connection needs authorization.")
        expect(refusal.refusalCode).toBe("auth_required")
    })

    it("states nothing when the body carries no message", () => {
        for (const body of [
            "",
            "<!doctype html><html></html>",
            "{}",
            JSON.stringify({status: {code: 422}}),
        ]) {
            expect(reasonOf(readSendRefusal(422, body))).toBeNull()
        }
    })
})

describe("sendFailureReason", () => {
    const lostAgent = "You no longer have access to the agent of this chat."
    const unknown = "The message did not reach the agent. Try again."
    it.each<[string, unknown, string]>([
        ["a stated reason", readSendRefusal(422, sdkEnvelope("Refused.")), "Refused."],
        ["no stated reason", readSendRefusal(422, "{}"), unknown],
        ["no refusal at all", new Error("boom"), unknown],
        ["a lost connection", new TypeError("Failed to fetch"), TRANSPORT_ERROR_MESSAGE],
        ["a lost agent, whatever the body says", readSendRefusal(403, "Forbidden"), lostAgent],
    ])("says %s", (_, error, reason) => {
        expect(sendFailureReason(error).text).toBe(reason)
        expect(sendFailureReason(error).brief).toBeTruthy()
    })
})
