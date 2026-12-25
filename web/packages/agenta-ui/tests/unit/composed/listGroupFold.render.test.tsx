// @vitest-environment jsdom
import {act, cleanup, render} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ListGroup} from "../../../src/composed/layout/list-group"
import {ListRow} from "../../../src/composed/layout/list-row"
import {PaneShell} from "../../../src/shell/pane"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

const Group = ({rows, query = ""}: {rows: string[]; query?: string}) => (
    <ListGroup label={{children: "Added"}} foldKey={query}>
        {rows.map((row) => (
            <p key={row}>{row}</p>
        ))}
    </ListGroup>
)
const drawn = (host: HTMLElement) =>
    [...host.querySelectorAll("p")].map((row) => [row.textContent, row.parentElement?.dataset.fold])
const group = (host: HTMLElement) => host.querySelector("section")?.dataset.fold
const settle = () => act(() => vi.advanceTimersByTime(200))

describe("ListGroup foldKey", () => {
    it("a new row folds in, and one that left stays at its place until it has folded", () => {
        const {container, rerender} = render(<Group rows={["a", "b", "c"]} />)
        expect(drawn(container).map(([, phase]) => phase)).toEqual(["still", "still", "still"])
        rerender(<Group rows={["a", "c", "d"]} />)
        expect(drawn(container)).toEqual([
            ["a", "still"],
            ["b", "leaving"],
            ["c", "still"],
            ["d", "entering"],
        ])
        settle()
        expect(drawn(container)).toEqual([
            ["a", "still"],
            ["c", "still"],
            ["d", "still"],
        ])
    })

    it("a search swaps the rows at once", () => {
        const {container, rerender} = render(<Group rows={["a", "b"]} />)
        rerender(<Group rows={["b", "c"]} query="x" />)
        expect(drawn(container)).toEqual([
            ["b", "still"],
            ["c", "still"],
        ])
    })

    it("rows that take the place of their loading shape fade in; a search does not", () => {
        const fades = (host: HTMLElement) => host.querySelector(".ag-pane-swap") !== null
        const {container, rerender} = render(<Group rows={["shape"]} query="loading" />)
        expect(fades(container)).toBe(false)
        rerender(<Group rows={["a"]} query="" />)
        expect(fades(container)).toBe(true)
        cleanup()
        const search = render(<Group rows={["a"]} />)
        search.rerender(<Group rows={["b"]} query="x" />)
        expect(fades(search.container)).toBe(false)
    })

    it("the whole group folds with its first and its last row, and draws nothing between", () => {
        const {container, rerender} = render(<Group rows={[]} />)
        expect(container.childElementCount).toBe(0)
        rerender(<Group rows={["a"]} />)
        expect(group(container)).toBe("entering")
        settle()
        expect(group(container)).toBe("still")
        rerender(<Group rows={[]} />)
        expect(group(container)).toBe("leaving")
        settle()
        expect(container.childElementCount).toBe(0)
    })

    it("a row that leaves gives its focus to the next row, the one before, then the view", async () => {
        const Pane = ({rows}: {rows: string[]}) => (
            <PaneShell layout={{kind: "page"}}>
                <ListGroup label={{children: "Added"}} foldKey="">
                    {rows.map((row) => (
                        <ListRow key={row} title={row} onOpen={() => undefined} />
                    ))}
                </ListGroup>
            </PaneShell>
        )
        const {container, rerender} = render(<Pane rows={["a", "b", "c"]} />)
        const focused = () => document.activeElement?.textContent
        const rows = [...container.querySelectorAll("button")]
        rows[1].focus()
        const leave = (rows: string[]) => act(async () => rerender(<Pane rows={rows} />))
        await leave(["a", "c"])
        expect(focused()).toBe("c")
        settle()
        await leave(["a"])
        expect(focused()).toBe("a")
        settle()
        await leave([])
        expect(document.activeElement?.hasAttribute("data-pane")).toBe(true)
    })

    it("a row that leaves without the focus moves nothing", () => {
        const {rerender} = render(<Group rows={["a", "b"]} />)
        rerender(<Group rows={["b"]} />)
        expect(document.activeElement).toBe(document.body)
    })
})
