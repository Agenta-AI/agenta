// @vitest-environment jsdom
/** `?automation=` on a page that lists sessions goes to the automation's page, with no history entry. */
import {cleanup, render} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

const router = vi.hoisted(() => ({push: vi.fn(), replace: vi.fn()}))
vi.mock("next/router", () => ({useRouter: () => router}))
vi.mock("@agenta/entity-ui/gatewayTrigger", () => ({TriggerDeliveriesDrawer: () => null}))

import {SessionAutomationTargets} from "@/features/sessions/SessionAutomationTargets"

afterEach(() => {
    cleanup()
    router.replace.mockClear()
    window.history.replaceState(null, "", "/")
})

const arrive = (url: string) => {
    window.history.replaceState(null, "", url)
    render(<SessionAutomationTargets base="/w/ws/p/pr" />)
}

it("replaces a page that an automation link opened", () => {
    arrive("/w/ws/p/pr/sessions?automation=auto-1")
    expect(router.replace).toHaveBeenCalledWith("/w/ws/p/pr/automations/auto-1")
    expect(router.push).not.toHaveBeenCalled()
})

it("leaves the page alone without a link", () => {
    arrive("/w/ws/p/pr/sessions?view=mine")
    expect(router.replace).not.toHaveBeenCalled()
})
