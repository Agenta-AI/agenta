// @vitest-environment jsdom
// What a failed run offers in the app, and which surface each way out opens.
import {act} from "react"

import {SUBSCRIPTION_LOGIN_CODES} from "@agenta/chat/transcript"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, describe, expect, it, vi} from "vitest"

import {TurnRunFailure} from "@/features/chat/TurnRunFailure"

import {routerPush, routerQuery} from "../support/nextRouter"
import {WithQueryClient} from "../support/queryClient"

vi.mock("next/router", () => import("../support/nextRouter").then((m) => m.nextRouterModule))

const topUpOffer = vi.hoisted(() => ({status: "unavailable" as string, calls: [] as unknown[]}))
// Checkout needs `edit_billing`; the check itself is covered by its own suite.
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermission: () => true,
    useProjectPermissionState: () => ({allowed: true, pending: false}),
}))
vi.mock("@agenta/settings-ui", () => ({
    useTopUpOffer: (params: {enabled?: boolean}) => {
        topUpOffer.calls.push(params)
        return {data: params.enabled ? {status: topUpOffer.status, packs: []} : undefined}
    },
}))

// The in-place surfaces, reduced to a marker that says which one opened.
vi.mock("@/features/chat/RunErrorProviderDrawer", () => ({
    RunErrorProviderDrawer: ({open, providerKind}: {open: boolean; providerKind?: string}) =>
        open ? <div>[providers drawer: {providerKind ?? "catalog"}]</div> : null,
}))
vi.mock("@/features/chat/RunErrorBuyCreditsDialog", () => ({
    RunErrorBuyCreditsDialog: ({open}: {open: boolean}) =>
        open ? <div>[buy credits dialog]</div> : null,
}))
vi.mock("@/features/chat/RunErrorPlansDialog", () => ({
    RunErrorPlansDialog: ({open}: {open: boolean}) => (open ? <div>[plans dialog]</div> : null),
}))
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const runtime = globalThis as typeof globalThis & {__env?: Record<string, string>}
let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
    if (root) act(() => root!.unmount())
    root = undefined
    host = undefined
    routerPush.mockClear()
    delete runtime.__env
    topUpOffer.status = "unavailable"
    topUpOffer.calls = []
})

const show = (text: string, code?: string) => {
    host = document.createElement("div")
    root = createRoot(host)
    act(() =>
        root!.render(
            <WithQueryClient>
                <Provider store={createStore()}>
                    <TurnRunFailure failure={{text, code}} />
                </Provider>
            </WithQueryClient>,
        ),
    )
    return shown()
}

const shown = () => (host?.textContent ?? "").replace(/\s+/g, " ").trim()

const press = (label: string) => {
    const target = [...(host?.querySelectorAll("button") ?? [])].find(
        (button) => button.textContent?.trim() === label,
    )
    expect(target, `no button labelled "${label}"`).toBeTruthy()
    act(() => target!.click())
}

/** Press a card whose surface is a dynamic chunk, then let that chunk land. */
const pressAndLoad = async (label: string) => {
    press(label)
    await act(async () => {
        await vi.dynamicImportSettled()
    })
}

const billingOn = () => {
    runtime.__env = {NEXT_PUBLIC_AGENTA_BILLING_ENABLED: "true"}
}

describe("a failed run in the app: its ways out open in place", () => {
    it("err-starter opens the providers, and the credits where packs can be bought", async () => {
        billingOn()
        topUpOffer.status = "available"
        show("Out of starter credits.", "starter_credits_exhausted")
        await pressAndLoad("Buy credits")
        expect(shown()).toContain("[buy credits dialog]")
        await pressAndLoad("Add key")
        expect(shown()).toContain("[providers drawer: catalog]")
        expect(routerPush).not.toHaveBeenCalled()
    })

    it("err-key opens the form of the provider that refused the key", async () => {
        const anthropic =
            '401: {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}} anthropic'
        show(anthropic, "upstream_rejected")
        await pressAndLoad("Update key")
        expect(shown()).toContain("[providers drawer: anthropic]")
    })

    it.each([...SUBSCRIPTION_LOGIN_CODES])("err-subscription %s goes to the providers", (code) => {
        show("Your Claude sign-in expired.", code)
        press("Open AI providers")
        expect(routerPush).toHaveBeenCalledWith("/w/ws-1/p/proj-1/settings?tab=llms")
    })

    it("err-plans opens the plans where billing is on", async () => {
        billingOn()
        show("Your plan allows 2 agents at a time.", "concurrent_turns_limit")
        await pressAndLoad("See plans")
        expect(shown()).toContain("[plans dialog]")
        // Credits do not clear this limit, so nobody asks about packs.
        expect(topUpOffer.calls.some((call) => (call as {enabled: boolean}).enabled)).toBe(false)
    })

    it("err-billing-off and a page without a project offer nothing they cannot open", () => {
        expect(show("Limit.", "turn_time_limit_reached")).not.toContain("See plans")
        act(() => root!.unmount())
        delete routerQuery.project_id
        try {
            expect(show("Out of credits.", "starter_credits_exhausted")).not.toContain("Add key")
        } finally {
            routerQuery.project_id = "proj-1"
        }
    })
})
