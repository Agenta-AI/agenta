// @vitest-environment jsdom
import {act, cleanup, render} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ListGroup} from "../../../src/composed/layout/list-group"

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
})
