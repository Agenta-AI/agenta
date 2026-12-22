// @vitest-environment jsdom
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {cleanup, fireEvent, render} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import type {ColumnDefs} from "../../src/data/infinite-virtual-table/columnDef"
import {InfiniteVirtualTableFeatureShell} from "../../src/data/infinite-virtual-table/features"

/**
 * Both observability tables render through this shell, so the empty case has to keep its
 * chrome here too — a header that disappears with the rows takes the column controls with it.
 */

interface Row {
    key: string
    session_id: string
}

const columns: ColumnDefs<Row> = [
    {key: "session_id", title: "Session", dataIndex: "session_id", width: 200},
    {key: "extra", title: "Extra", dataIndex: "key", width: 120},
]

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver
// Rows track their viewport visibility; jsdom has no IntersectionObserver.
globalThis.IntersectionObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
        return []
    }
} as unknown as typeof IntersectionObserver

afterEach(cleanup)

const pagination = (rows: Row[]) => ({
    rows,
    loadNextPage: () => undefined,
    resetPages: () => undefined,
    paginationInfo: {
        hasMore: false,
        nextCursor: null,
        nextOffset: null,
        isFetching: false,
        totalCount: rows.length,
    },
})

describe("InfiniteVirtualTableFeatureShell", () => {
    it("gives a drag to the host that keeps the widths, and draws what the host keeps", () => {
        // The traces table keeps its widths in its saved view: a drag must reach it, and an
        // empty set (Reset column widths) must bring the declared widths back.
        const onWidthsChange = vi.fn()
        const shell = (widths: Record<string, number>) => (
            <QueryClientProvider client={new QueryClient()}>
                <InfiniteVirtualTableFeatureShell<Row>
                    tableScope={{scopeId: "widths", pageSize: 50}}
                    columns={columns}
                    rowKey="session_id"
                    pagination={pagination([{key: "r1", session_id: "s1"}])}
                    resizableColumns={{widths, onWidthsChange}}
                />
            </QueryClientProvider>
        )
        const {container, rerender} = render(shell({}))
        const handle = container.querySelector('[data-resize-handle="session_id"]')
        expect(handle).not.toBeNull()
        fireEvent.mouseDown(handle!, {clientX: 200})
        fireEvent.mouseMove(document, {clientX: 260})
        fireEvent.mouseUp(document, {clientX: 260})
        expect(onWidthsChange).toHaveBeenCalled()
        const saved = onWidthsChange.mock.calls.at(-1)?.[0] as Record<string, number>
        expect(saved.session_id).toBeGreaterThan(200)

        rerender(shell({session_id: 320}))
        expect(container.querySelector<HTMLElement>("colgroup col")?.style.width).toBe("320px")
    })

    it("keeps the header when there are no rows, with the empty state inside it", () => {
        const client = new QueryClient()
        const {container} = render(
            <QueryClientProvider client={client}>
                <InfiniteVirtualTableFeatureShell<Row>
                    tableScope={{scopeId: "test", pageSize: 50}}
                    columns={columns}
                    rowKey="session_id"
                    pagination={{
                        rows: [],
                        loadNextPage: () => undefined,
                        resetPages: () => undefined,
                        paginationInfo: {
                            hasMore: false,
                            nextCursor: null,
                            nextOffset: null,
                            isFetching: false,
                            totalCount: 0,
                        },
                    }}
                    tableProps={{locale: {emptyText: "No sessions yet"}}}
                />
            </QueryClientProvider>,
        )

        expect(container.querySelectorAll(".avt-head-cell").length).toBeGreaterThan(0)
        expect(container.textContent).toContain("No sessions yet")
    })
})
