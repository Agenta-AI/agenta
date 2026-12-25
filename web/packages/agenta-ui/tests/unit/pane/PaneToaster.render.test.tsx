// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    PaneFrame,
    PaneShell,
    PaneToaster,
    PaneSaveToast,
    PaneToastProvider,
    usePaneToast,
    type PaneSaveStatus,
} from "../../../src/shell/pane"

afterEach(cleanup)

const Row = ({onUndo, onRemove}: {onUndo: () => void; onRemove: () => void}) => {
    const {show} = usePaneToast()
    return (
        <button
            onClick={() => {
                show({
                    kind: "success",
                    text: "Subagent removed",
                    action: {label: "Undo", onSelect: onUndo},
                })
                onRemove()
            }}
        >
            remove
        </button>
    )
}

describe("usePaneToast", () => {
    it("shows in its own pane, outlives the row that raised it, and Undo runs once", async () => {
        const onUndo = vi.fn()
        const List = () => {
            const [shown, setShown] = useState(true)
            return shown ? <Row onUndo={onUndo} onRemove={() => setShown(false)} /> : <p>empty</p>
        }
        render(
            <>
                <div data-testid="other">
                    <PaneShell layout={{kind: "page"}}>other pane</PaneShell>
                </div>
                <div data-testid="pane">
                    <PaneShell layout={{kind: "page"}}>
                        <List />
                    </PaneShell>
                </div>
            </>,
        )
        fireEvent.click(screen.getByText("remove"))
        expect(await screen.findByText("Subagent removed")).toBeTruthy()
        expect(screen.getByText("empty")).toBeTruthy()
        expect(screen.getByTestId("pane").textContent).toContain("Subagent removed")
        expect(screen.getByTestId("other").textContent).not.toContain("Subagent removed")
        fireEvent.click(screen.getByRole("button", {name: "Undo"}))
        await waitFor(() => expect(screen.queryByText("Subagent removed")).toBeNull())
        expect(onUndo).toHaveBeenCalledOnce()
    })

    it("a pinned failure leaves with its subject, and a later one offers no action", async () => {
        const onRetry = vi.fn()
        const failLater: Record<string, () => void> = {}
        const Title = ({chat}: {chat: string}) => {
            const {show} = usePaneToast(chat)
            failLater[chat] = () =>
                show({
                    id: "chat-action",
                    kind: "error",
                    text: `Could not delete ${chat}`,
                    pinned: true,
                    action: {label: "Retry", onSelect: onRetry},
                })
            return <button onClick={failLater[chat]}>delete</button>
        }
        const page = (chat: string) => (
            <PaneShell layout={{kind: "page"}}>
                <Title chat={chat} />
            </PaneShell>
        )
        const {rerender} = render(page("A"))
        fireEvent.click(screen.getByText("delete"))
        expect(await screen.findByRole("button", {name: "Retry"})).toBeTruthy()
        rerender(page("B"))
        await waitFor(() => expect(screen.queryByText("Could not delete A")).toBeNull())
        // The first delete answers only now, with chat B on screen.
        act(() => failLater.A())
        expect(await screen.findByText("Could not delete A")).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
    })

    it("a toast shown again at once after it was dismissed stays", async () => {
        const Again = () => {
            const {show, dismiss} = usePaneToast()
            const fail = () =>
                show({id: "save", kind: "error", text: "Could not save", pinned: true})
            return (
                <>
                    <button onClick={fail}>save</button>
                    <button
                        onClick={() => {
                            dismiss("save")
                            fail()
                        }}
                    >
                        again
                    </button>
                </>
            )
        }
        render(
            <PaneShell layout={{kind: "page"}}>
                <Again />
            </PaneShell>,
        )
        fireEvent.click(screen.getByText("save"))
        await screen.findByText("Could not save")
        fireEvent.click(screen.getByText("again"))
        await new Promise((resolve) => setTimeout(resolve, 600))
        expect(screen.getAllByText("Could not save")).toHaveLength(1)
    })

    it("a toast has a × only when it has no action", async () => {
        const Both = () => {
            const {show} = usePaneToast()
            const undo = {label: "Undo", onSelect: () => undefined}
            return (
                <>
                    <button onClick={() => show({kind: "success", text: "Deleted"})}>plain</button>
                    <button onClick={() => show({kind: "success", text: "Removed", action: undo})}>
                        undoable
                    </button>
                </>
            )
        }
        render(
            <PaneShell layout={{kind: "page"}}>
                <Both />
            </PaneShell>,
        )
        const close = (text: string) =>
            screen.getByText(text).closest("li")!.querySelector("[data-close-button]")
        fireEvent.click(screen.getByText("plain"))
        await screen.findByText("Deleted")
        expect(close("Deleted")).toBeTruthy()
        fireEvent.click(screen.getByText("undoable"))
        await screen.findByText("Removed")
        expect(close("Removed")).toBeNull()
    })

    it("a failed save keeps its toast during the retry, and loses it once a save works", async () => {
        const failed: PaneSaveStatus = {
            kind: "failed",
            reason: "Could not save",
            onRetry: () => undefined,
        }
        const page = (status: PaneSaveStatus) => (
            <PaneShell layout={{kind: "page"}}>
                <PaneSaveToast status={status} />
            </PaneShell>
        )
        const {rerender} = render(page(failed))
        await screen.findByText("Could not save")
        rerender(page({kind: "saving"}))
        await waitFor(() => expect(document.querySelector(".animate-spin")).toBeTruthy())
        expect(screen.getByText("Could not save")).toBeTruthy()
        rerender(page({kind: "saved"}))
        await waitFor(() => expect(screen.queryByText("Could not save")).toBeNull())
    })

    it("the header beside an open pane shows its toasts in the pane, and a page in the page", async () => {
        const Fail = ({text}: {text: string}) => {
            const {show} = usePaneToast()
            return <button onClick={() => show({kind: "error", text})}>{text}</button>
        }
        render(
            <PaneToastProvider>
                <div data-testid="page-foot">
                    <PaneToaster />
                </div>
                <Fail text="page failed" />
                <PaneFrame
                    open
                    kind="docked"
                    width={400}
                    onWidthCommit={() => undefined}
                    pageMinWidth={360}
                    label="Configuration"
                    onClose={() => undefined}
                    pageHeader={<Fail text="archive failed" />}
                    page={null}
                >
                    <PaneShell>pane</PaneShell>
                </PaneFrame>
            </PaneToastProvider>,
        )
        const page = screen.getByTestId("page-foot")
        const pane = screen.getByTestId("pane-frame")
        fireEvent.click(screen.getByRole("button", {name: "archive failed"}))
        await waitFor(() => expect(pane.textContent).toContain("archive failed"))
        fireEvent.click(screen.getByRole("button", {name: "page failed"}))
        await waitFor(() => expect(page.textContent).toContain("page failed"))
        expect(page.textContent).not.toContain("archive failed")
        expect(pane.textContent).not.toContain("page failed")
    })
})
