// @vitest-environment jsdom
/**
 * The quick actions of a new chat on the builder page: "Optimize an agent" asks which agent first
 * and names it in the request.
 */
import {act, type ReactNode} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

// The picker answers at once with one agent, as a click on its row does.
vi.mock("@/features/builder-page/AgentPicker", () => ({
    AgentPicker: ({
        trigger,
        onPick,
    }: {
        trigger: ReactNode
        onPick: (agent: {id: string; name: string}) => void
    }) => (
        <span data-testid="picker" onClick={() => onPick({id: "agent-1", name: "Support triage"})}>
            {trigger}
        </span>
    ),
}))

import {PageQuickActions} from "@/features/builder-page/PageQuickActions"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
let root: Root
const seen = {filled: [] as string[], picked: [] as string[]}

beforeEach(() => {
    seen.filled = []
    seen.picked = []
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
        root.render(
            <PageQuickActions
                onFill={(text) => seen.filled.push(text)}
                onPickAgent={(agent) => seen.picked.push(agent.id)}
                onMoreIdeas={() => undefined}
            />,
        ),
    )
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const buttons = () => [...host.querySelectorAll("button")]
const click = (label: string) =>
    act(() =>
        buttons()
            .find((button) => button.textContent === label)
            ?.click(),
    )

describe("PageQuickActions", () => {
    it("names the picked agent in the Optimize request and sets its chip", () => {
        click("Optimize an agent")
        expect(seen.picked).toEqual(["agent-1"])
        expect(seen.filled).toHaveLength(1)
        expect(seen.filled[0]).toMatch(/^Optimize Support triage\. Write 3 test requests/)
    })
})
