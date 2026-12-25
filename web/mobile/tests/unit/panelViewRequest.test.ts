// @vitest-environment jsdom
/** A link to an automation shows it over the Automations tab, whatever tab the panel had stored. */
import type {ViewRequest} from "@agenta/ui/view-stack"
import {act, renderHook} from "@testing-library/react"
import {expect, it, vi} from "vitest"

import {viewTab} from "@/features/agent-layout/agentPanelState"
import {usePanelViewRequest} from "@/features/agent-layout/usePanelViewRequest"
import {automationRunView, automationView} from "@/features/automations/automationView"

const asRequest = (view: unknown) => ({view, params: {}, target: {kind: "project"}}) as ViewRequest

const ask = async (view: unknown, opens: boolean) => {
    const selectTab = vi.fn()
    const {result} = renderHook(() => usePanelViewRequest(async () => true, selectTab))
    let answer: Promise<boolean> | undefined
    await act(async () => {
        answer = result.current.requestView(asRequest(view))
    })
    await act(async () => result.current.viewRequest?.resolve(opens))
    expect(await answer).toBe(opens)
    return selectTab
}

it("selects the tab of the view that opened", async () => {
    expect(await ask(automationView, true)).toHaveBeenCalledWith("automations")
    expect(await ask(automationRunView, true)).toHaveBeenCalledWith("automations")
    expect(await ask({id: "agent.model"}, true)).toHaveBeenCalledWith("agent")
})

it("leaves the tab when the person keeps the open form", async () => {
    expect(await ask(automationView, false)).not.toHaveBeenCalled()
})

it("opens an automation beside the builder chat on the same tab", () => {
    expect(viewTab(asRequest(automationView))).toBe("automations")
    expect(viewTab(asRequest({id: "agent.versionHistory"}))).toBe("agent")
})
