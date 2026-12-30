/** The loading shape of the Model view takes no text: the view that replaces it could not keep it. */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("../../src/DrillInView/SchemaControls/agentTemplate/views/ModelViewBody", () => ({
    default: () => createElement("input", {"data-testid": "loaded"}),
}))

// No stack around the view here, so its title goes nowhere.
vi.mock("@agenta/ui/view-stack", async (original) => ({
    ...(await original<object>()),
    useViewTitle: () => undefined,
}))

import {modelView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/modelView"

afterEach(() => vi.unstubAllGlobals())

it("takes no text in its search until the view is there", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    const host = document.body.appendChild(document.createElement("div"))
    const root = createRoot(host)
    const props = {
        params: {},
        target: {kind: "agent_draft", revisionId: "rev-1"},
        nav: {},
        readOnly: false,
    } as unknown as Parameters<typeof modelView.Component>[0]
    act(() => root.render(createElement(modelView.Component, props)))
    expect(host.querySelector("input")?.closest("[inert]")).toBeTruthy()
    await act(() => vi.dynamicImportSettled())
    expect(host.querySelector("[data-testid=loaded]")).toBeTruthy()
    act(() => root.unmount())
    host.remove()
})
