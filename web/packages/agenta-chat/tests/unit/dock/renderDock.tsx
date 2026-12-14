import type {ReactNode} from "react"

import {render} from "@testing-library/react"

import {DockStack, type DockEntry, type DockKind} from "../../../src/dock"

/** One test dock entry: the renderer under test, in its own slot of a real stack. */
export const dockEntry = (
    key: string,
    render: () => ReactNode,
    {
        kind = "approval",
        name = key,
        status = "Needs approval",
    }: {
        kind?: DockKind
        name?: string
        status?: string
    } = {},
): DockEntry => ({key, kind, name, status, mark: <span />, render})

/** Renders entries in a real `DockStack`, as the host does. */
export const renderDocks = (entries: DockEntry[], props: {focusComposer?: () => void} = {}) => {
    const view = render(<DockStack entries={entries} {...props} />)
    return {
        ...view,
        rerenderDocks: (next: DockEntry[]) =>
            view.rerender(<DockStack entries={next} {...props} />),
    }
}
