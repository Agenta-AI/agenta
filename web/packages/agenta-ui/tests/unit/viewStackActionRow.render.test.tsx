// @vitest-environment jsdom
import {act, cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {
    defineView,
    useViewStack,
    useViewTitle,
    ViewFooterStart,
    ViewStackHost,
    type ViewDef,
} from "../../src/shell/view-stack"

const bodyView = (id: string, action: boolean, actionRow?: false): ViewDef<object> =>
    defineView({
        id,
        apply: "immediate",
        actionRow,
        Component: () => {
            useViewTitle("list")
            return (
                <>
                    <span>list body</span>
                    {action ? (
                        <ViewFooterStart>
                            <button type="button">Remove from agent</button>
                        </ViewFooterStart>
                    ) : null}
                </>
            )
        },
    })

const Opener = ({view}: {view: ViewDef<object>}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, {}, {kind: "project"})}>open</button>
}

const openIn = async (view: ViewDef<object>) => {
    render(
        <ViewStackHost rootTitle="Agent">
            <Opener view={view} />
        </ViewStackHost>,
    )
    await act(async () => screen.getByText("open").click())
    expect(await screen.findByText("list body")).toBeTruthy()
}

afterEach(cleanup)

describe("ViewDef.actionRow", () => {
    it("an immediate view has a footer with its own action, and no Done", async () => {
        await openIn(bodyView("test.withAction", true))
        const remove = screen.getByRole("button", {name: "Remove from agent"})
        expect(remove.closest("[data-slot=pane-footer]")).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Done"})).toBeNull()
    })

    it("false draws no footer", async () => {
        await openIn(bodyView("test.noRow", false, false))
        expect(document.querySelector("[data-slot=pane-footer]")).toBeNull()
    })
})
