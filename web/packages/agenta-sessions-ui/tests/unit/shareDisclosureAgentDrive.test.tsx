/**
 * The agent share confirm: an agent without connected accounts names its volume only when sharing
 * it opens a private volume; with connected accounts the text stays as it was.
 */
import {act} from "react"

import type {ShareDisclosure} from "@agenta/entities/sharing"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useShareDisclosureText} from "../../src/sharing/useShareDisclosureText"

vi.mock("@agenta/entities/secret", async () => {
    const {atom} = await import("jotai")
    return {personalAccountsAccessAtom: atom("on")}
})

const base: ShareDisclosure = {
    connections: [],
    turns_use_run_credentials: true,
    files_and_tool_results_shared: true,
    trace_readers_can_read: true,
}

const Body = ({disclosure}: {disclosure: ShareDisclosure}) => {
    const text = useShareDisclosureText(
        {kind: "agent", agentName: "Docs Q&A", projectName: "Default"},
        disclosure,
        () => "Gmail",
    )
    return <p>{text.body}</p>
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const bodyFor = (disclosure: ShareDisclosure) => {
    act(() => root.render(<Body disclosure={disclosure} />))
    return host.textContent
}

describe("agent share confirm", () => {
    it("names the volume when the agent has a private volume and no accounts", () => {
        expect(bodyFor({...base, private_drives: ["docs-qa-files"]})).toBe(
            "Everyone in Default will be able to see and run this agent, and open the files in its volume.",
        )
    })

    it("keeps the short sentence when the agent has no private volume", () => {
        expect(bodyFor({...base, private_drives: []})).toBe(
            "Everyone in Default will be able to see and run this agent.",
        )
        expect(bodyFor(base)).toBe("Everyone in Default will be able to see and run this agent.")
    })

    it("names the accounts and the volume when the agent has both", () => {
        expect(
            bodyFor({
                ...base,
                connections: [{provider: "composio", integration: "gmail", connection: "c1"}],
                private_drives: ["docs-qa-files"],
            }),
        ).toBe(
            "Everyone in Default will be able to run this agent, make it use its connected accounts (Gmail), and open the files in its volume.",
        )
    })
})
