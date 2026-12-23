// @vitest-environment jsdom
import {act} from "react"

import type {WebhookSubscription} from "@agenta/entities/webhook"
import {editingWebhookAtom, isWebhookDrawerOpenAtom} from "@agenta/entities/webhook"
import {QueryClient} from "@tanstack/react-query"
import {createStore, getDefaultStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const client = vi.hoisted(() => ({
    editWebhookSubscription: vi.fn(),
    createWebhookSubscription: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/sdk/resources")>()),
    getWebhooksClient: () => client,
}))

import {WebhookFormSheet} from "@/features/settings/WebhookFormSheet"

const STORED: WebhookSubscription = {
    id: "s1",
    name: "Deploys",
    description: "Tells the build server",
    tags: {team: "platform"},
    meta: {source: "api"},
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    flags: {is_active: false},
    secret_id: "secret-1",
    data: {
        url: "https://example.com/hook",
        // A masked value is still sent back as it was read.
        headers: {"X-Token": "****", "X-Source": "agenta"},
        payload_fields: {ref: "$.event.attributes.ref"},
        auth_mode: "authorization",
        event_types: ["environments.revisions.committed", "webhooks.subscriptions.tested"],
    },
}

const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.trim() === label,
    )

const typeInto = (input: HTMLInputElement, value: string) =>
    act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
        setter?.call(input, value)
        input.dispatchEvent(new Event("input", {bubbles: true}))
    })

describe("WebhookFormSheet", () => {
    let root: Root
    let host: HTMLDivElement

    const open = async (editing?: WebhookSubscription) => {
        const store = createStore()
        store.set(editingWebhookAtom, editing)
        store.set(isWebhookDrawerOpenAtom, true)
        await act(async () => {
            root.render(
                <Provider store={store}>
                    <WebhookFormSheet onSuccess={vi.fn()} />
                </Provider>,
            )
        })
    }
    const nameInput = () => document.querySelector("[role=dialog] input") as HTMLInputElement

    beforeEach(() => {
        getDefaultStore().set(queryClientAtom, new QueryClient())
        client.editWebhookSubscription.mockReset().mockResolvedValue({count: 1})
        client.createWebhookSubscription.mockReset().mockResolvedValue({count: 1})
        host = document.createElement("div")
        document.body.appendChild(host)
        root = createRoot(host)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })

    it("sends back every field it does not show when only the name changes", async () => {
        await open(STORED)
        await typeInto(nameInput(), "Renamed")
        await act(async () => button("Save")!.click())

        expect(client.editWebhookSubscription).toHaveBeenCalledTimes(1)
        expect(client.editWebhookSubscription.mock.calls[0][0]).toEqual({
            subscription_id: "s1",
            subscription: {
                id: "s1",
                name: "Renamed",
                description: STORED.description,
                tags: STORED.tags,
                meta: STORED.meta,
                flags: STORED.flags,
                data: STORED.data,
            },
        })
    })

    it("does not narrow a subscription that receives every event", async () => {
        const {event_types: _, ...data} = STORED.data
        await open({...STORED, data})
        await act(async () => button("Save")!.click())

        const {subscription} = client.editWebhookSubscription.mock.calls[0][0]
        expect(subscription.data.event_types).toBeUndefined()
    })

    it("creates a subscription for the event it shows", async () => {
        await open()
        await typeInto(
            document.querySelector("[role=dialog] input[type=url]") as HTMLInputElement,
            "https://example.com/new",
        )
        await act(async () => button("Subscribe")!.click())

        expect(client.createWebhookSubscription.mock.calls[0][0].subscription.data).toEqual({
            url: "https://example.com/new",
            event_types: ["environments.revisions.committed"],
            auth_mode: "signature",
        })
    })
})
