// @vitest-environment jsdom
import {useEffect, useState} from "react"

import {act, cleanup, createEvent, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {PaneFrame, type PaneFrameProps} from "../../../src/shell/pane"

// jsdom has no PointerEvent, so a pointer event would lose its position and its pointer.
class TestPointerEvent extends MouseEvent {
    pointerId: number
    constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 0
    }
}
vi.stubGlobal("PointerEvent", TestPointerEvent)

afterEach(cleanup)

const Frame = (props: Partial<PaneFrameProps>) => (
    <PaneFrame
        open
        kind="docked"
        width={400}
        onWidthCommit={() => undefined}
        pageMinWidth={360}
        label="Configuration"
        onClose={() => undefined}
        page={<input aria-label="page field" />}
        {...props}
    >
        {props.children ?? <input aria-label="pane field" />}
    </PaneFrame>
)
const edge = () => screen.getByRole("separator")
const pane = () => screen.getByTestId("pane-frame")

describe("PaneFrame width", () => {
    it("a drag draws live and stores once, on release", () => {
        const store = vi.fn()
        render(<Frame onWidthCommit={store} />)
        fireEvent.pointerDown(edge(), {button: 0, pointerId: 1, clientX: 500})
        fireEvent.pointerMove(edge(), {pointerId: 1, clientX: 450})
        expect(edge().getAttribute("aria-valuenow")).toBe("450")
        expect(store).not.toHaveBeenCalled()
        fireEvent.pointerUp(edge(), {pointerId: 1, clientX: 440})
        expect(store.mock.calls).toEqual([[460]])
    })

    it("a cancelled drag and a click with no move store nothing", () => {
        const store = vi.fn()
        render(<Frame onWidthCommit={store} />)
        fireEvent.pointerDown(edge(), {button: 0, pointerId: 1, clientX: 500})
        fireEvent.pointerMove(edge(), {pointerId: 1, clientX: 450})
        fireEvent.pointerCancel(edge(), {pointerId: 1})
        expect(edge().getAttribute("aria-valuenow")).toBe("400")
        fireEvent.pointerDown(edge(), {button: 0, pointerId: 2, clientX: 500})
        fireEvent.pointerUp(edge(), {pointerId: 2, clientX: 500})
        expect(store).not.toHaveBeenCalled()
    })

    it("Escape during a drag goes back to the stored width, and the pane stays open", () => {
        const store = vi.fn()
        const close = vi.fn()
        render(<Frame onWidthCommit={store} onClose={close} />)
        fireEvent.pointerDown(edge(), {button: 0, pointerId: 1, clientX: 500})
        fireEvent.pointerMove(edge(), {pointerId: 1, clientX: 450})
        fireEvent.keyDown(edge(), {key: "Escape"})
        fireEvent.pointerUp(edge(), {pointerId: 1, clientX: 440})
        expect(edge().getAttribute("aria-valuenow")).toBe("400")
        expect(store).not.toHaveBeenCalled()
        expect(close).not.toHaveBeenCalled()
    })

    it("the keys store each step, and never go under 320px", () => {
        const store = vi.fn()
        render(<Frame width={330} onWidthCommit={store} />)
        fireEvent.keyDown(edge(), {key: "ArrowLeft"})
        fireEvent.keyDown(edge(), {key: "ArrowRight"})
        fireEvent.doubleClick(edge())
        expect(store.mock.calls).toEqual([[346], [320], [400]])
    })
})

describe("PaneFrame keys and focus", () => {
    it("Escape closes; one that something took, or that ends an IME word, does not", () => {
        const close = vi.fn()
        render(
            <Frame onClose={close}>
                <input aria-label="pane field" />
                <div role="menu">
                    <button>menu row</button>
                </div>
            </Frame>,
        )
        const field = screen.getByLabelText("pane field")
        const taken = createEvent.keyDown(field, {key: "Escape"})
        taken.preventDefault()
        fireEvent(field, taken)
        fireEvent.keyDown(field, {key: "Escape", isComposing: true})
        fireEvent.keyDown(screen.getByText("menu row"), {key: "Escape"})
        expect(close).not.toHaveBeenCalled()
        fireEvent.keyDown(field, {key: "Escape"})
        expect(close).toHaveBeenCalledOnce()
    })

    it("a host can keep a docked pane open on Escape; a floating one still closes", () => {
        const close = vi.fn()
        const {rerender} = render(<Frame escapeClosesDocked={false} onClose={close} />)
        fireEvent.keyDown(pane(), {key: "Escape"})
        expect(close).not.toHaveBeenCalled()
        rerender(<Frame kind="floating" escapeClosesDocked={false} onClose={close} />)
        fireEvent.keyDown(pane(), {key: "Escape"})
        expect(close).toHaveBeenCalledOnce()
    })

    it("opening takes the focus, and closing gives it back to what opened it", async () => {
        const Host = () => {
            const [open, setOpen] = useState(false)
            return (
                <Frame
                    open={open}
                    onClose={() => setOpen(false)}
                    page={<button onClick={() => setOpen(true)}>open pane</button>}
                />
            )
        }
        render(<Host />)
        const opener = screen.getByText("open pane")
        opener.focus()
        fireEvent.click(opener)
        expect(document.activeElement).toBe(pane())
        fireEvent.keyDown(pane(), {key: "Escape"})
        await waitFor(() => expect(document.activeElement).toBe(opener))
    })

    it("the resize edge comes after the content in the Tab order", () => {
        render(<Frame />)
        const order = screen.getByLabelText("pane field").compareDocumentPosition(edge())
        expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it("over a scrim, Escape in the page's header closes the pane", () => {
        const close = vi.fn()
        render(<Frame kind="floating" pageHeader={<button>header</button>} onClose={close} />)
        fireEvent.keyDown(screen.getByText("header"), {key: "Escape"})
        expect(close).toHaveBeenCalledOnce()
    })

    it("keeps the focus in the pane when the phone layout removes the edge", () => {
        const {rerender} = render(<Frame />)
        edge().focus()
        rerender(<Frame kind="phone" />)
        expect(document.activeElement).toBe(pane())
    })

    it("over the page, the page takes no focus and the scrim closes the pane", () => {
        const close = vi.fn()
        render(<Frame kind="floating" onClose={close} />)
        expect(screen.getByLabelText("page field").closest("[inert]")).toBeTruthy()
        fireEvent.click(screen.getByTestId("pane-scrim"))
        expect(close).toHaveBeenCalledOnce()
        cleanup()
        render(<Frame />)
        expect(screen.getByLabelText("page field").closest("[inert]")).toBeNull()
    })
})

describe("PaneFrame layouts", () => {
    it("keeps the page and the pane mounted across every kind, open and closed", () => {
        const mounted = vi.fn()
        const Probe = ({name}: {name: string}) => {
            useEffect(() => mounted(name), [name])
            return <p>{name}</p>
        }
        const page = <Probe name="page" />
        const children = <Probe name="pane" />
        const {rerender} = render(<Frame page={page}>{children}</Frame>)
        for (const kind of ["floating", "page", "phone", "docked"] as const)
            act(() =>
                rerender(
                    <Frame kind={kind} page={page}>
                        {children}
                    </Frame>,
                ),
            )
        rerender(
            <Frame open={false} page={page}>
                {children}
            </Frame>,
        )
        expect(mounted.mock.calls.flat().sort()).toEqual(["page", "pane"])
    })
})
