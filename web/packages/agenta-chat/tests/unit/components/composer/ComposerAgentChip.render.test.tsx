// @vitest-environment jsdom
import {createRef} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    agentPaletteItems,
    ComposerAgentChip,
    type ComposerAgent,
} from "../../../../src/components/composer/ComposerAgentChip"

import {stubWindow} from "./media"

afterEach(cleanup)

const agentWith = (currentId: string | null): ComposerAgent => ({
    agents: [
        {id: "a1", name: "Support triage", description: "Sorts new tickets"},
        {id: "a2", name: "Release notes"},
    ],
    currentId,
    onChange: vi.fn(),
    onRemove: vi.fn(),
    renderMark: (id) => <span data-mark={id} />,
})

const draw = (agent: ComposerAgent, {touch = false} = {}) => {
    stubWindow({touch})
    render(
        <ComposerAgentChip agent={agent} anchorRef={createRef()} compact={false} touch={touch} />,
    )
}

describe("the agent chip", () => {
    it("draws nothing until an agent is chosen", () => {
        draw(agentWith(null))
        expect(screen.queryByRole("button")).toBeNull()
    })

    it("names the chosen agent and removes it from its tile", () => {
        const agent = agentWith("a1")
        draw(agent)
        expect(
            screen.getByRole("button", {name: "Agent: Support triage. Change the agent"}),
        ).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Remove the agent"}))
        expect(agent.onRemove).toHaveBeenCalledTimes(1)
    })

    it("opens the picker with the current agent checked, and switches", async () => {
        const agent = agentWith("a1")
        draw(agent)
        await act(async () =>
            fireEvent.click(screen.getByRole("button", {name: /Change the agent/})),
        )
        const options = screen.getAllByRole("option")
        expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false"])
        expect(options[0].textContent).toContain("current")
        await act(async () => {
            options[1].dispatchEvent(new MouseEvent("mousedown", {bubbles: true, cancelable: true}))
        })
        expect(agent.onChange).toHaveBeenCalledWith("a2")
    })

    it("shows each agent's own mark and description, and opens with the menu motion", async () => {
        draw(agentWith("a2"))
        await act(async () =>
            fireEvent.click(screen.getByRole("button", {name: /Change the agent/})),
        )
        const [first] = screen.getAllByRole("option")
        expect(first.textContent).toContain("Sorts new tickets")
        expect(first.querySelector('[data-mark="a1"]')).not.toBeNull()
        expect(document.querySelector(".ag-overlay-motion")).not.toBeNull()
    })

    it("says when an agent has no description, so a default name does not read as an action", async () => {
        draw(agentWith("a1"))
        await act(async () =>
            fireEvent.click(screen.getByRole("button", {name: /Change the agent/})),
        )
        const second = screen.getAllByRole("option")[1]
        expect(second.textContent).toContain("Release notes")
        expect(second.textContent).toContain("No description")
        expect(second.className).toContain("min-h-9")
    })

    it("picks with the keyboard", async () => {
        const agent = agentWith("a1")
        draw(agent)
        await act(async () =>
            fireEvent.click(screen.getByRole("button", {name: /Change the agent/})),
        )
        const list = screen.getByRole("listbox")
        await act(async () => fireEvent.keyDown(list, {key: "ArrowDown"}))
        await act(async () => fireEvent.keyDown(list, {key: "Enter"}))
        expect(agent.onChange).toHaveBeenCalledWith("a2")
    })

    it("keeps the tile a mark on touch and gives a trailing remove", () => {
        const agent = agentWith("a1")
        draw(agent, {touch: true})
        expect(screen.getAllByRole("button", {name: "Remove the agent"})).toHaveLength(1)
    })

    it("feeds the / list the same rows", () => {
        const items = agentPaletteItems(agentWith("a2"))
        expect(items.map((i) => [i.label, i.current])).toEqual([
            ["Support triage", false],
            ["Release notes", true],
        ])
    })
})
