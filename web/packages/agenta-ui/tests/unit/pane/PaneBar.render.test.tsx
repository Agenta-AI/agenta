// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {PaneBar, PaneShell, type PaneFeatures, type PaneTab} from "../../../src/shell/pane"

afterEach(cleanup)

const TABS: PaneTab[] = [
    {id: "config", label: "Configuration", status: "idle", closable: true},
    {id: "files", label: "Files", status: "idle", closable: true},
    {id: "builder", label: "Builder", status: "idle", closable: true},
]

const Bar = ({
    tabs = TABS,
    features,
    onRetry,
}: {
    tabs?: PaneTab[]
    features?: Partial<PaneFeatures>
    onRetry?: () => void
}) => {
    const [open, setOpen] = useState(tabs)
    const [active, setActive] = useState<string | null>("config")
    const closed = TABS.filter((tab) => !open.some((each) => each.id === tab.id)).map((tab) => ({
        key: tab.id,
        label: tab.label,
        onSelect: () => {
            setOpen([...open, tab])
            setActive(tab.id)
        },
    }))
    return (
        <PaneShell
            layout={{kind: "docked", size: "regular"}}
            features={features}
            bar={
                <PaneBar
                    tabs={open}
                    active={active}
                    panelId="body"
                    onActivate={setActive}
                    onCloseTab={(id) => {
                        const left = open.filter((tab) => tab.id !== id)
                        setOpen(left)
                        if (id === active) setActive(left[0]?.id ?? null)
                    }}
                    add={
                        closed.length > 0
                            ? {kind: "items", label: "Open an item", items: closed}
                            : undefined
                    }
                    fullScreen={{on: false, onToggle: () => undefined}}
                    saveStatus={
                        onRetry
                            ? {kind: "failed", reason: "The draft was not saved.", onRetry}
                            : undefined
                    }
                    close={{onClose: () => undefined}}
                />
            }
        >
            <div id="body" role="tabpanel" />
        </PaneShell>
    )
}

const tab = (name: string | RegExp) => screen.getByRole("tab", {name})

describe("PaneBar", () => {
    it("arrows, Home and End move over the tabs; Enter opens one", () => {
        render(<Bar />)
        tab("Configuration").focus()
        fireEvent.keyDown(tab("Configuration"), {key: "ArrowLeft"})
        expect(document.activeElement).toBe(tab("Builder"))
        fireEvent.keyDown(tab("Builder"), {key: "Home"})
        fireEvent.keyDown(tab("Configuration"), {key: "ArrowRight"})
        expect(document.activeElement).toBe(tab("Files"))
        // Moving does not open.
        expect(tab("Files").getAttribute("aria-selected")).toBe("false")
        fireEvent.keyDown(tab("Files"), {key: "Enter"})
        expect(tab("Files").getAttribute("aria-selected")).toBe("true")
    })

    it("Delete closes a tab, and the focus moves to the tab that is active then", async () => {
        render(<Bar />)
        tab("Configuration").focus()
        await act(async () => {
            fireEvent.keyDown(tab("Configuration"), {key: "Delete"})
        })
        expect(screen.queryByRole("tab", {name: "Configuration"})).toBeNull()
        await waitFor(() => expect(document.activeElement).toBe(tab("Files")))
    })

    it("a tab with edits shows a dot and says so; its × stays in reach", () => {
        render(<Bar tabs={[{...TABS[0], status: "dirty"}, TABS[1]]} />)
        expect(tab("Configuration, Unsaved changes")).toBeTruthy()
        expect(screen.getAllByTestId("pane-tab-dirty")).toHaveLength(1)
        expect(screen.getByRole("button", {name: "Close Configuration"})).toBeTruthy()
    })

    it("a switched-off feature removes its control", () => {
        render(<Bar tabs={TABS.slice(0, 2)} />)
        expect(screen.getByRole("button", {name: "Open an item"})).toBeTruthy()
        expect(screen.getByRole("button", {name: "Full screen"})).toBeTruthy()
        cleanup()
        render(<Bar tabs={TABS.slice(0, 2)} features={{addTab: false, fullScreen: false}} />)
        expect(screen.queryByRole("button", {name: "Open an item"})).toBeNull()
        expect(screen.queryByRole("button", {name: "Full screen"})).toBeNull()
        expect(screen.getByRole("button", {name: "Close the pane"})).toBeTruthy()
    })

    it("a failed save shows in the bar and in one toast; both try again", async () => {
        const onRetry = vi.fn()
        render(<Bar onRetry={onRetry} />)
        fireEvent.click(screen.getByRole("button", {name: /^Not saved/}))
        expect(await screen.findByText("The draft was not saved.")).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Retry"}))
        expect(onRetry).toHaveBeenCalledTimes(2)
    })

    it("a pick in the + menu moves the focus to the opened tab, also when + goes away", async () => {
        render(<Bar tabs={TABS.slice(0, 2)} />)
        fireEvent.keyDown(screen.getByRole("button", {name: "Open an item"}), {key: "Enter"})
        fireEvent.click(await screen.findByRole("menuitem", {name: "Builder"}))
        await waitFor(() => expect(document.activeElement).toBe(tab("Builder")))
        expect(screen.queryByRole("button", {name: "Open an item"})).toBeNull()
    })
})
