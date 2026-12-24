// @vitest-environment jsdom
/** A dialog opened from code gives the focus back to what had it, as one with a trigger does. */
import {useState, type ReactNode} from "react"

import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogTitle,
} from "../../src/primitives/alert-dialog"
import {Dialog, DialogContent, DialogTitle} from "../../src/primitives/dialog"
import {Sheet, SheetContent, SheetTitle} from "../../src/primitives/sheet"

afterEach(cleanup)

type Kind = (props: {open: boolean; close: () => void}) => ReactNode

const KINDS: [string, Kind][] = [
    [
        "dialog",
        ({open, close}) => (
            <Dialog open={open} onOpenChange={close}>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Title</DialogTitle>
                    <button onClick={close}>Done</button>
                </DialogContent>
            </Dialog>
        ),
    ],
    [
        "dialog whose field focuses itself",
        ({open, close}) => (
            <Dialog open={open} onOpenChange={close}>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Title</DialogTitle>
                    <input autoFocus />
                    <button onClick={close}>Done</button>
                </DialogContent>
            </Dialog>
        ),
    ],
    [
        "alert dialog",
        ({open, close}) => (
            <AlertDialog open={open} onOpenChange={close}>
                <AlertDialogContent aria-describedby={undefined}>
                    <AlertDialogTitle>Title</AlertDialogTitle>
                    <AlertDialogCancel>Done</AlertDialogCancel>
                </AlertDialogContent>
            </AlertDialog>
        ),
    ],
    [
        "sheet",
        ({open, close}) => (
            <Sheet open={open} onOpenChange={close}>
                <SheetContent aria-describedby={undefined}>
                    <SheetTitle>Title</SheetTitle>
                    <button onClick={close}>Done</button>
                </SheetContent>
            </Sheet>
        ),
    ],
]

const Page = ({Overlay}: {Overlay: Kind}) => {
    const [open, setOpen] = useState(false)
    return (
        <>
            <button onClick={() => setOpen(true)}>Opener</button>
            <Overlay open={open} close={() => setOpen(false)} />
        </>
    )
}

describe("focus after a dialog closes", () => {
    it.each(KINDS)("%s gives it back to the button that opened it", async (_name, Overlay) => {
        render(<Page Overlay={Overlay} />)
        const opener = screen.getByRole("button", {name: "Opener"})
        opener.focus()
        fireEvent.click(opener)
        const done = await screen.findByRole("button", {name: "Done"})
        await waitFor(() => expect(document.activeElement).not.toBe(opener))
        fireEvent.click(done)
        await waitFor(() => expect(document.activeElement).toBe(opener))
    })
})
