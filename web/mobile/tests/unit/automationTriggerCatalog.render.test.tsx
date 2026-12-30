// @vitest-environment jsdom
/** "Add an app trigger": a connected app shows once, and a failed read stays while Retry runs. */
import {useEffect} from "react"

import {useViewStack, ViewStackHost} from "@agenta/ui/view-stack"
import {act, cleanup, render, screen, within} from "@testing-library/react"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

const app = (key: string, name: string) => ({key, name, logo: null, description: null})
const read = vi.hoisted(() => ({
    catalog: {} as Record<string, unknown>,
    connections: {} as Record<string, unknown>,
}))
vi.mock("@agenta/entities/gatewayTrigger", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTrigger")>()),
    useTriggerCatalogIntegrations: () => read.catalog,
    useTriggerConnectionsQuery: () => read.connections,
}))

import TriggerCatalogViewBody from "../../../packages/agenta-automation-ui/src/catalog/TriggerCatalogViewBody"

const view = {id: "catalog", apply: "immediate" as const, Component: TriggerCatalogViewBody}
const Open = () => {
    const stack = useViewStack()
    useEffect(() => void stack.open(view, {}, {kind: "project"}), [])
    return null
}

beforeEach(() => {
    read.catalog = {
        integrations: [app("zendesk", "Zendesk"), app("linear", "Linear")],
        isLoading: false,
        failed: false,
        retrying: false,
        hasNextPage: false,
        isFetchingNextPage: false,
        requestMore: vi.fn(),
        refetch: vi.fn(),
    }
    read.connections = {
        connections: [
            {
                id: "c-1",
                name: "Support",
                slug: "support",
                integration_key: "zendesk",
                flags: {is_active: true, is_valid: true},
            },
        ],
        isLoading: false,
        failed: false,
        retrying: false,
        refetch: vi.fn(),
    }
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const show = () =>
    act(async () => {
        render(
            <ViewStackHost>
                <Open />
            </ViewStackHost>,
        )
    })
const newApps = () => within(screen.getByRole("region", {name: "Or connect a new app"}))

it("shows a connected app only under the connections", async () => {
    await show()
    expect(screen.getAllByText("Zendesk")).toHaveLength(1)
    expect(newApps().queryByText("Zendesk")).toBeNull()
    expect(newApps().getByText("Linear")).toBeTruthy()
})

it("keeps the failed line, with a busy Retry, while the apps load again", async () => {
    Object.assign(read.catalog, {integrations: [], failed: true, isLoading: true, retrying: true})
    await show()
    expect(screen.getByText("Could not load the apps.")).toBeTruthy()
    expect(screen.getByRole("button", {name: "Retry"}).getAttribute("aria-busy")).toBe("true")
})

it("names no new app while the connections load: one of them can be connected", async () => {
    Object.assign(read.connections, {connections: [], isLoading: true})
    await show()
    expect(screen.queryByText("Zendesk")).toBeNull()
    expect(screen.queryByText("Linear")).toBeNull()
})
