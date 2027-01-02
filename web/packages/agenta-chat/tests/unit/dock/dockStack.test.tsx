import {useState} from "react"

import {act, cleanup, fireEvent, screen, waitFor, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DockShell, QueueDock, useDockSlot, type DockKind} from "../../../src/dock"

import {dockEntry, renderDocks} from "./renderDock"

/** A dock with one field and Deny / Approve, answered through the slot like every renderer. */
const TestDock = ({run}: {run: (approved: boolean) => unknown}) => {
    const slot = useDockSlot()
    const [value, setValue] = useState("")
    return (
        <DockShell
            mark={<span />}
            title={slot.name}
            actions={[
                {
                    label: "Deny",
                    role: "dismiss",
                    onPress: () => void slot.answer(() => run(false), {outcome: "Denied"}),
                },
                {
                    label: "Approve",
                    role: "primary",
                    onPress: () => void slot.answer(() => run(true), {outcome: "Approved"}),
                },
            ]}
        >
            <input
                aria-label={`${slot.name} value`}
                value={value}
                onChange={(e) => setValue(e.target.value)}
            />
        </DockShell>
    )
}

const entry = (
    key: string,
    run: (approved: boolean) => unknown = () => undefined,
    kind: DockKind = "approval",
) => dockEntry(key, () => <TestDock run={run} />, {kind})

const slotOf = (name: string) =>
    screen.getByRole("region", {name: `Needs approval: ${name}`, hidden: true}).parentElement!

afterEach(cleanup)

describe("DockStack", () => {
    it("closes a dock at once on an answer and brings it back with its value and banner when the call fails", async () => {
        let reject!: (error: Error) => void
        const run = vi.fn(() => new Promise((_, no) => (reject = no)))
        renderDocks([entry("Slack", run)])
        fireEvent.change(screen.getByLabelText("Slack value"), {target: {value: "typed"}})

        fireEvent.click(screen.getByRole("button", {name: "Approve"}))
        const slot = slotOf("Slack")
        expect(slot.className).toContain("ag-dock-fold")
        expect(slot.hasAttribute("inert")).toBe(true)

        await act(async () => reject(new Error("Your answer did not go through.")))
        await waitFor(() =>
            expect(screen.getByRole("alert").textContent).toContain("did not go through"),
        )
        expect(slotOf("Slack").hasAttribute("inert")).toBe(false)
        expect((screen.getByLabelText("Slack value") as HTMLInputElement).value).toBe("typed")
    })

    it("drops the second tap of a double tap, which lands on the next dock", async () => {
        const second = vi.fn()
        renderDocks([entry("Slack"), entry("GitHub", second)])
        const approve = (name: string) =>
            within(slotOf(name)).getByRole("button", {name: "Approve", hidden: true})
        await act(async () => void fireEvent.click(approve("Slack"), {detail: 1}))
        fireEvent.animationEnd(slotOf("Slack"))
        await act(async () => void fireEvent.click(approve("GitHub"), {detail: 2}))
        expect(second).not.toHaveBeenCalled()
        // A key press is not a tap.
        await act(async () => void fireEvent.click(approve("GitHub"), {detail: 0}))
        expect(second).toHaveBeenCalledTimes(1)
    })

    it("opens again, with fresh values, for a request that came just after the answer", async () => {
        const asking = (...asks: string[]) => [{...entry("Slack"), asks}]
        const {rerenderDocks} = renderDocks(asking("A"))
        fireEvent.change(screen.getByLabelText("Slack value"), {target: {value: "typed"}})
        await act(async () => void fireEvent.click(screen.getByRole("button", {name: "Approve"})))
        fireEvent.animationEnd(slotOf("Slack"))

        rerenderDocks(asking("A", "B"))
        expect(slotOf("Slack").hasAttribute("inert")).toBe(true)
        rerenderDocks(asking("B"))
        expect(slotOf("Slack").hasAttribute("inert")).toBe(false)
        expect(slotOf("Slack").hidden).toBe(false)
        expect((screen.getByLabelText("Slack value") as HTMLInputElement).value).toBe("")
    })

    it("folds out the front dock when the host takes it away, as a composer send does", () => {
        const {rerenderDocks} = renderDocks([entry("Slack")])
        rerenderDocks([])
        const slot = slotOf("Slack")
        expect(slot.className).toContain("ag-dock-fold")
        expect(slot.hasAttribute("inert")).toBe(true)
        fireEvent.animationEnd(slot)
        expect(screen.queryByRole("region", {hidden: true})).toBeNull()
    })

    it("eases every height change over duration-base with ease-out", () => {
        renderDocks([entry("Slack")])
        const clip = screen.getByRole("region", {name: "Needs approval: Slack"}).firstElementChild!
        expect(clip.className).toContain("duration-base")
        expect(clip.className).toContain("ease-out")
    })

    it("keeps a new request behind while the front dock has focus, and lets it take the front otherwise", () => {
        const {rerenderDocks} = renderDocks([entry("Question", undefined, "question")])
        screen.getByLabelText("Question value").focus()
        rerenderDocks([entry("Question", undefined, "question"), entry("Slack")])
        expect(slotOf("Question").hidden).toBe(false)
        expect(
            screen.getByRole("button", {name: "Bring forward: Slack, Needs approval"}),
        ).toBeTruthy()

        const other = renderDocks([entry("Notion", undefined, "question")])
        other.rerenderDocks([entry("Notion", undefined, "question"), entry("Linear")])
        expect(
            other.container.querySelector<HTMLElement>(
                "[aria-label='Needs approval: Linear'][data-dock]",
            ),
        ).toBeTruthy()
    })

    it("slides a request that arrives behind into the stack as a plain edge, with no rise", async () => {
        const {rerenderDocks} = renderDocks([entry("Question", undefined, "question")])
        screen.getByLabelText("Question value").focus()
        rerenderDocks([entry("Question", undefined, "question"), entry("Slack")])
        const edge = screen.getByRole("button", {name: "Bring forward: Slack, Needs approval"})
        expect(edge.dataset.top).toBe("0")
        await waitFor(() => expect(edge.dataset.top).toBe("-10"))
        expect(edge.childElementCount).toBe(0)
        expect(edge.textContent).toBe("")
    })

    it("stacks the queued messages behind a request, and brings them forward on click", () => {
        const queue = () =>
            dockEntry(
                "1 queued message",
                () => (
                    <QueueDock>
                        <p>hello later</p>
                    </QueueDock>
                ),
                {kind: "queue", status: "Waits for your answer"},
            )
        const hidden = (text: string) => screen.getByText(text).closest("[hidden]") !== null
        const {rerenderDocks} = renderDocks([queue()])
        expect(hidden("hello later")).toBe(false)

        rerenderDocks([queue(), entry("Slack")])
        expect(hidden("hello later")).toBe(true)
        fireEvent.click(
            screen.getByRole("button", {
                name: "Bring forward: 1 queued message, Waits for your answer",
            }),
        )
        expect(hidden("hello later")).toBe(false)
    })

    it.each(["approval", "session-approval", "secret", "question", "connection"] as const)(
        "puts an arriving %s in front of the queue, even while the queue has focus",
        (kind) => {
            const focusComposer = vi.fn()
            const queue = dockEntry(
                "queue",
                () => (
                    <QueueDock>
                        <button>Collapse</button>
                    </QueueDock>
                ),
                {kind: "queue"},
            )
            const {rerenderDocks} = renderDocks([queue], {focusComposer})
            screen.getByRole("button", {name: "Collapse"}).focus()

            rerenderDocks([queue, entry("Slack", undefined, kind)])

            expect(slotOf("Slack").hidden).toBe(false)
            expect(screen.getByRole("button", {name: /Bring forward: queue/})).toBeTruthy()
            expect(focusComposer).toHaveBeenCalledOnce()
        },
    )

    it("keeps a request in front when a message is queued after it", () => {
        const {rerenderDocks} = renderDocks([entry("Slack")])

        rerenderDocks([
            entry("Slack"),
            dockEntry("queue", () => <QueueDock>later</QueueDock>, {kind: "queue"}),
        ])

        expect(slotOf("Slack").hasAttribute("hidden")).toBe(false)
        expect(screen.getByRole("button", {name: /Bring forward: queue/})).toBeTruthy()
    })

    it("shows three waiting docks as plain cards that lift on hover and come forward on click", () => {
        renderDocks(["A", "B", "C", "D", "E", "F"].map((key) => entry(key)))
        const edges = screen.getAllByRole("button", {
            name: /^Bring forward: [B-F], Needs approval$/,
        })
        expect(edges).toHaveLength(3)
        fireEvent.mouseEnter(edges[0])
        fireEvent.focus(edges[0])
        expect(edges[0].dataset.top).toBe("-10")
        expect(edges[0].textContent).toBe("")
        // Ends where the front dock starts, so it never covers that dock's top border.
        expect(edges[0].style.height).toContain("10px")
        expect(edges[0].className).toContain("hover:[--lift:4px]")
        expect(edges[0].className).toContain("focus-ring")
        fireEvent.click(edges[2])
        expect(slotOf("D").hidden).toBe(false)
        expect(slotOf("A").hidden).toBe(true)
    })

    it("eases the shell from the old dock's height to the new one's when an edge is clicked", () => {
        const heights: Record<string, number> = {Slack: 208, GitHub: 74}
        const height = vi
            .spyOn(HTMLElement.prototype, "offsetHeight", "get")
            .mockImplementation(function (this: HTMLElement) {
                return heights[this.getAttribute("aria-label")?.split(": ")[1] ?? ""] ?? 0
            })
        const animate = vi.fn(() => ({cancel: vi.fn()}))
        HTMLElement.prototype.animate = animate as never
        try {
            renderDocks([entry("Slack"), entry("GitHub")])
            expect(animate).not.toHaveBeenCalled()

            fireEvent.click(screen.getByRole("button", {name: /Bring forward: GitHub/}))

            expect(animate).toHaveBeenCalledTimes(1)
            expect(animate).toHaveBeenCalledWith(
                [{height: "208px"}, {height: "74px"}],
                expect.objectContaining({duration: 200}),
            )
        } finally {
            height.mockRestore()
            delete (HTMLElement.prototype as Partial<HTMLElement>).animate
        }
    })

    it("answers only the front dock with ⌘↵, and never from the composer", () => {
        const front = vi.fn()
        const behind = vi.fn()
        renderDocks([entry("A", front), entry("B", behind)])
        fireEvent.keyDown(document.body, {key: "Enter", metaKey: true})
        expect(front).toHaveBeenCalledTimes(1)
        expect(behind).not.toHaveBeenCalled()

        const composer = document.createElement("textarea")
        document.body.appendChild(composer)
        composer.focus()
        fireEvent.keyDown(composer, {key: "Enter", metaKey: true})
        expect(front).toHaveBeenCalledTimes(1)
        composer.remove()
    })

    it("cycles the waiting docks with ⌥↓", () => {
        renderDocks([entry("A"), entry("B")])
        fireEvent.keyDown(document.body, {key: "ArrowDown", altKey: true})
        expect(slotOf("B").hidden).toBe(false)
    })
})
