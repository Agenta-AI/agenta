// @vitest-environment jsdom
import {useEffect, useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, expect, it} from "vitest"

import {EmptyBlock} from "../../../src/composed/feedback/empty-block"
import {ListGroup} from "../../../src/composed/layout/list-group"
import {ListRow} from "../../../src/composed/layout/list-row"
import {PaneConfirmDialog, PanePage, PaneRoot} from "../../../src/shell/pane"
import {
    defineView,
    useViewForm,
    useViewStack,
    useViewTitle,
    ViewStackHost,
} from "../../../src/shell/view-stack"

import {openView, renderInPane} from "./paneTestUtils"

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}
afterEach(cleanup)

const button = (name: string) => screen.getByRole("button", {name, hidden: true})
const press = async (name: string) => {
    const node = button(name)
    node.focus()
    await act(async () => node.click())
}
const focused = () =>
    document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent
const drop = (name: string) => (rows: string[]) => rows.filter((row) => row !== name)

const row = (name: string, verb: string, onSelect: () => void) => (
    <ListRow
        key={name}
        title={name}
        actions={[{key: verb, label: `${verb} ${name}`, icon: <i />, onSelect}]}
    />
)

it("the last row of a list that moves to another list leaves the focus in the view", async () => {
    const Catalog = () => {
        const [rest, setRest] = useState(["Gmail"])
        return (
            <>
                <ListGroup label={{children: "On this agent"}}>
                    {row("Slack", "Remove", () => undefined)}
                </ListGroup>
                {rest.length > 0 ? (
                    <ListGroup label={{children: "Connected"}}>
                        {rest.map((name) => row(name, "Add", () => setRest(drop(name))))}
                    </ListGroup>
                ) : null}
            </>
        )
    }
    renderInPane(<Catalog />)
    await press("Add Gmail")
    expect(focused()).toBe("Remove Slack")
})

it("after a confirmed Remove: the next row, the row before, then the + of the section", async () => {
    const Secrets = () => {
        const [rows, setRows] = useState(["A", "B", "C"])
        const [asks, setAsks] = useState<string | null>(null)
        return (
            <>
                <ListGroup
                    label={{
                        children: "Secrets",
                        action: {kind: "add", label: "Attach a secret", onSelect: () => undefined},
                    }}
                    foldKey="secrets"
                >
                    {rows.length > 0
                        ? rows.map((name) => row(name, "Remove", () => setAsks(name)))
                        : [<p key="empty">No secrets yet</p>]}
                </ListGroup>
                <PaneConfirmDialog
                    open={asks !== null}
                    onOpenChange={() => setAsks(null)}
                    title="Remove?"
                    confirmLabel="Yes"
                    onConfirm={() => setRows(drop(asks ?? ""))}
                />
            </>
        )
    }
    renderInPane(<Secrets />)
    for (const [name, next] of [
        ["B", "Remove C"],
        ["C", "Remove A"],
        ["A", "Attach a secret"],
    ]) {
        await press(`Remove ${name}`)
        await press("Yes")
        await waitFor(() => expect(focused()).toBe(next))
    }
})

it("a button that is off for a while gets the focus back; until then the view has it", async () => {
    let setBusy: (busy: boolean) => void = () => undefined
    const Form = () => {
        const [busy, set] = useState(false)
        setBusy = set
        return (
            <PaneRoot>
                <button disabled={busy}>Connect</button>
            </PaneRoot>
        )
    }
    renderInPane(<Form />)
    button("Connect").focus()
    await act(async () => setBusy(true))
    expect(document.activeElement?.hasAttribute("data-view-body")).toBe(true)
    await act(async () => setBusy(false))
    expect(focused()).toBe("Connect")
})

it("a phone section takes the focus when it opens, and its row has it again after", async () => {
    let show: (open: boolean) => void = () => undefined
    const Phone = () => {
        const [open, setOpen] = useState(false)
        show = setOpen
        return (
            <PaneRoot>
                {open ? (
                    <div key="screen">
                        <ListGroup aria-label="Skills">
                            {row("triage", "Open", () => undefined)}
                        </ListGroup>
                    </div>
                ) : (
                    <div key="list">
                        <ListGroup aria-label="Sections">
                            <ListRow title="Model" focusKey="model" onOpen={() => undefined} />
                            <ListRow
                                title="Skills"
                                focusKey="skills"
                                onOpen={() => setOpen(true)}
                            />
                        </ListGroup>
                    </div>
                )}
            </PaneRoot>
        )
    }
    renderInPane(<Phone />, {kind: "phone"})
    await press("Skills")
    expect(document.activeElement?.hasAttribute("data-view-body")).toBe(true)
    await act(async () => show(false))
    expect(focused()).toBe("Skills")
})

it("a list page has the focus on what opened the item, also from its header", async () => {
    const List = ({loading = false}: {loading?: boolean}) => (
        <div key="list">
            <button data-focus-key="new">New automation</button>
            <PanePage phone={false} focusName="automations">
                {loading ? null : (
                    <ListGroup aria-label="Automations">
                        <ListRow title="Digest" focusKey="1" onOpen={() => undefined} />
                        <ListRow title="Report" focusKey="2" onOpen={() => undefined} />
                    </ListGroup>
                )}
            </PanePage>
        </div>
    )
    const {rerender} = render(<List />)
    for (const name of ["Report", "New automation"]) {
        button(name).focus()
        rerender(<p key="item">item</p>)
        expect(document.activeElement).toBe(document.body)
        rerender(<List loading />)
        rerender(<List />)
        await waitFor(() => expect(focused()).toBe(name))
    }
    // A page that opens from elsewhere takes nothing.
    ;(document.activeElement as HTMLElement).blur()
    button("New automation").removeAttribute("data-focus-key")
    button("New automation").focus()
    rerender(<p key="item">item</p>)
    rerender(<List />)
    await act(async () => undefined)
    expect(document.activeElement).toBe(document.body)
})

it("a view goes back to the button of the page's header, which hides while a view is open", async () => {
    const view = defineView<object>({
        id: "test.new",
        apply: "immediate",
        Component: () => {
            useViewTitle("New")
            return <p>new body</p>
        },
    })
    let openIt: () => void = () => undefined
    const Opener = ({onDepth}: {onDepth: (depth: number) => void}) => {
        const stack = useViewStack()
        openIt = () => void stack.open(view, {}, {kind: "project"})
        useEffect(() => onDepth(stack.depth), [stack.depth, onDepth])
        return <p>list</p>
    }
    const Page = () => {
        const [depth, setDepth] = useState(0)
        return (
            <>
                <button disabled={depth > 0} onClick={() => openIt()}>
                    New
                </button>
                <PanePage phone={false}>
                    <ViewStackHost rootTitle="Automations">
                        <PaneRoot>
                            <Opener onDepth={setDepth} />
                        </PaneRoot>
                    </ViewStackHost>
                </PanePage>
            </>
        )
    }
    render(<Page />)
    await press("New")
    expect(document.activeElement).toBe(openView())
    fireEvent.keyDown(document.activeElement!, {key: "Escape"})
    await waitFor(() => expect(focused()).toBe("New"))
})

it("Clear search gives the focus to the search field, which then takes the next letters", async () => {
    const Search = () => {
        const [query, setQuery] = useState("zz")
        return (
            <>
                <input type="search" aria-label="Search" value={query} onChange={() => undefined} />
                {query ? (
                    <EmptyBlock
                        icon={<i />}
                        title="Nothing"
                        action={{clearSearch: () => setQuery("")}}
                    />
                ) : null}
            </>
        )
    }
    render(<Search />)
    await press("Clear search")
    expect(focused()).toBe("Search")
})

it("what a screen reader is told does not stay as an old state", async () => {
    let finish: (saved: boolean) => void = () => undefined
    const view = defineView<object>({
        id: "test.save",
        apply: "on_save",
        Component: () => {
            useViewTitle("Connect")
            useViewForm({
                dirty: true,
                blocked: null,
                save: () => new Promise<boolean>((resolve) => (finish = resolve)),
            })
            return <p>form</p>
        },
    })
    const Opener = () => {
        const stack = useViewStack()
        return <button onClick={() => void stack.open(view, {}, {kind: "project"})}>open</button>
    }
    renderInPane(
        <ViewStackHost rootTitle="Agent">
            <Opener />
        </ViewStackHost>,
    )
    await press("open")
    await press("Save")
    const said = () => screen.getAllByRole("status", {hidden: true}).map((each) => each.textContent)
    expect(said()).toContain("Saving")
    await act(async () => finish(false))
    expect(said()).not.toContain("Saving")
})
