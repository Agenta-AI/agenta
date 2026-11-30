// @vitest-environment jsdom
import {fireEvent, render, screen, cleanup} from "@testing-library/react"
import {getDefaultStore} from "jotai"
import {afterEach, expect, it} from "vitest"

import {
    openMainSidebar,
    selectedSidebarAtom,
    setSelectedSidebar,
} from "../../src/features/agent-sidebar/selectedSidebar"
import {BuilderSidebarExpand} from "../../src/features/builder-page/BuilderSidebarExpand"

afterEach(() => {
    cleanup()
    openMainSidebar()
})

it("opens the builder sidebar from the chat header and hides the expand control", () => {
    openMainSidebar()
    render(<BuilderSidebarExpand />)
    fireEvent.click(screen.getByRole("button", {name: "Open Builder"}))
    expect(getDefaultStore().get(selectedSidebarAtom)).toEqual({kind: "builder", from: "main"})
    expect(screen.queryByRole("button", {name: "Open Builder"})).toBeNull()
})

it("does not offer builder expand when an agent sidebar shows", () => {
    setSelectedSidebar({kind: "agent", agentId: "support", from: "main"})
    render(<BuilderSidebarExpand />)
    expect(screen.queryByRole("button", {name: "Open Builder"})).toBeNull()
})
