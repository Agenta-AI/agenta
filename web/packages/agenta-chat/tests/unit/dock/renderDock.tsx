import type {ReactNode} from "react"

import {TooltipProvider} from "@agenta/ui/ui"
import {render} from "@testing-library/react"

import {DockStack, type DockEntry, type DockKind} from "../../../src/dock"

/** One test dock entry: the renderer under test, in its own slot of a real stack. */
export const dockEntry = (
    key: string,
    render: () => ReactNode,
    {kind = "approval", name = key, status = "Needs approval"}: {
        kind?: DockKind
        name?: string
        status?: string
    } = {},
): DockEntry => ({key, kind, name, status, mark: <span />, render})

/** Renders entries in a real `DockStack`, as the host does. */
export const renderDocks = (entries: DockEntry[]) => {
    const view = render(
        <TooltipProvider>
            <DockStack entries={entries} />
        </TooltipProvider>,
    )
    return {
        ...view,
        rerenderDocks: (next: DockEntry[]) =>
            view.rerender(
                <TooltipProvider>
                    <DockStack entries={next} />
                </TooltipProvider>,
            ),
    }
}
