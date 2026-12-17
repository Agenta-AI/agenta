import {act, createElement} from "react"

import {CLIENT_TOOL_INTERACTION_ENDED_OUTPUT, type ClientToolMeta} from "@agenta/shared/clientTools"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it} from "vitest"

import {SecretRequestWidget} from "../../src/clientTools/SecretRequestWidget"

let host: HTMLDivElement
let root: Root

beforeAll(() => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const show = (output: unknown) => {
    const meta = {
        toolName: "request_secret",
        toolCallId: "t1",
        input: {name: "LINEAR_API_KEY"},
        output,
        settled: true,
    } as unknown as ClientToolMeta
    act(() => root.render(createElement(SecretRequestWidget, {meta})))
    return host.textContent ?? ""
}

describe("SecretRequestWidget", () => {
    it("says the request ended, not that the person skipped it, when the runtime ended it", () => {
        const text = show(CLIENT_TOOL_INTERACTION_ENDED_OUTPUT)
        expect(text).toBe("LINEAR_API_KEY request ended")
    })

    it("says the person skipped a secret they declined", () => {
        expect(show({status: "declined"})).toBe("Skipped LINEAR_API_KEY")
    })
})
