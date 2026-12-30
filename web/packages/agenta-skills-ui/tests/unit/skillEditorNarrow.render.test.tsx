/** The Skills page in a narrow window: Files covers the editor, and a new file takes the caret. */
import {act, useState} from "react"

import {RightPaneHost} from "@agenta/ui/pane"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)

import {EMPTY_SKILL_DRAFT} from "../../src/skillDraft"
import {SkillEditor} from "../../src/SkillEditor"

import {button, press, render, type, until, untilFocused} from "./domHelpers"

const WINDOW_WIDTH = 900
const later = () => act(async () => new Promise((resolve) => setTimeout(resolve, 80)))

beforeEach(() => {
    const matches = (query: string) =>
        [...query.matchAll(/\((min|max)-width:\s*([\d.]+)px\)/g)].every(([, side, px]) =>
            side === "min" ? WINDOW_WIDTH >= Number(px) : WINDOW_WIDTH <= Number(px),
        )
    vi.stubGlobal("matchMedia", (query: string) => ({
        matches: matches(query),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }))
    // jsdom focuses what is inert; a browser does not.
    const focus = HTMLElement.prototype.focus
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
        this: HTMLElement,
        options?: FocusOptions,
    ) {
        if (!this.closest("[inert]")) focus.call(this, options)
    })
})
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

const Page = () => {
    const [draft, setDraft] = useState(EMPTY_SKILL_DRAFT)
    const [slot, setSlot] = useState<HTMLDivElement | null>(null)
    return (
        <RightPaneHost>
            <div ref={setSlot} />
            <SkillEditor draft={draft} onChange={setDraft} filesToggleSlot={slot} />
        </RightPaneHost>
    )
}
const openFiles = async () => {
    await render(<Page />)
    const toggle = await until(() => button("Files"))
    await act(async () => toggle.focus())
    await press("Files")
    await until(() => button("Add files"))
    await later()
    return toggle
}

it.each(["notes.md", "notes.txt"])("a new file wins over the button: %s", async (path) => {
    await openFiles()
    await press("Add files")
    await press("New file")
    await type('input[aria-label="File path"]', path)
    await act(async () => {
        document
            .querySelector('input[aria-label="File path"]')
            ?.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}))
    })
    await untilFocused(path)
    // The button does not take it back.
    await later()
    expect(document.activeElement?.outerHTML).toContain(`aria-label="${path}"`)
    expect(document.activeElement?.tagName).toBe("TEXTAREA")
})

it("a close with no new file gives the focus back to the button", async () => {
    const toggle = await openFiles()
    await act(async () => {
        button("Add files")?.focus()
        button("Add files")?.dispatchEvent(
            new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}),
        )
    })
    await until(() => document.activeElement === toggle)
})
