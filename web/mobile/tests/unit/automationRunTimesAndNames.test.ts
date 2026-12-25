import {defaultAutomationName, runDuration, runTimeOfDay, runWhenLabel} from "@agenta/automation-ui"
import type {Automation} from "@agenta/automation-ui"
import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {afterAll, beforeAll, describe, expect, it, vi} from "vitest"

import {eventLabel} from "../../../packages/agenta-automation-ui/src/pickers/connectedApps"
import {loadRecentEvents} from "../../../packages/agenta-automation-ui/src/runs/sampledEvents"

const deliveries = vi.hoisted(() => ({list: [] as unknown[]}))
vi.mock("@agenta/entities/gatewayTrigger", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/gatewayTrigger")>()),
    queryTriggerDeliveries: async () => ({deliveries: deliveries.list}),
}))

// A zone away from UTC, so a local-time reading of the run would show another hour and day.
const originalTz = process.env.TZ
beforeAll(() => {
    process.env.TZ = "America/New_York"
})
afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
})

const delivery = (fields: Partial<TriggerDelivery>): TriggerDelivery =>
    ({id: "d1", event_id: "e1", ...fields}) as unknown as TriggerDelivery

describe("run times", () => {
    it("read in UTC, as the schedule's next run does", () => {
        const run = delivery({created_at: "2026-11-20T09:00:05Z", status: {message: "success"}})
        expect(runTimeOfDay(run)).toBe("09:00 UTC")
        expect(runWhenLabel(run, Date.parse("2026-11-20T23:30:00Z"))).toBe("Today 09:00 UTC")
        expect(runWhenLabel(run, Date.parse("2026-11-21T00:30:00Z"))).toBe("Yesterday 09:00 UTC")
    })
})

describe("how long a run took", () => {
    it("runs to the time of its status, which is when the run ended", () => {
        const run = delivery({
            created_at: "2026-11-20T09:00:00Z",
            updated_at: "2026-11-20T09:00:01Z",
            status: {message: "success", timestamp: "2026-11-20T09:00:42Z"},
        })
        expect(runDuration(run)).toBe("42s")
    })

    it("is not known while the run goes on", () => {
        const run = delivery({
            created_at: "2026-11-20T09:00:00Z",
            updated_at: "2026-11-20T09:00:05Z",
            status: {message: "dispatched", timestamp: "2026-11-20T09:00:05Z"},
        })
        expect(runDuration(run)).toBeNull()
    })
})

const automation = (fields: Partial<Automation>): Automation =>
    ({
        id: "new",
        kind: "schedule",
        name: "",
        description: "",
        agentId: "a1",
        isActive: true,
        cron: "0 9 * * 1,2,3,4,5",
        eventKey: null,
        connectionId: null,
        updatedAt: null,
        raw: {},
        ...fields,
    }) as Automation

describe("the name a new automation is saved under", () => {
    it("is the event's own name for an event automation", () => {
        const preview = automation({
            kind: "event",
            cron: null,
            eventKey: "ZENDESK_NEW_ZENDESK_TICKET_TRIGGER",
            connectionId: "c1",
        })
        expect(
            defaultAutomationName({
                typed: "",
                preview,
                agentName: "Support triage",
                eventName: "New Zendesk Ticket",
            }),
        ).toBe("New Zendesk Ticket")
    })

    it("keeps the generated name for a schedule", () => {
        expect(
            defaultAutomationName({
                typed: "",
                preview: automation({}),
                agentName: "Support triage",
                eventName: "",
            }),
        ).toBe("Weekdays at 09:00 UTC · Support triage")
    })

    it("is the typed name when the user typed one", () => {
        const preview = automation({kind: "event", cron: null, eventKey: "X_EVENT"})
        expect(
            defaultAutomationName({
                typed: "  Ticket triage ",
                preview,
                agentName: "Support triage",
                eventName: "New Zendesk Ticket",
            }),
        ).toBe("Ticket triage")
    })
})

describe("the name of an event", () => {
    it("is its key in words until the catalog names it", () => {
        expect(eventLabel(undefined, "ZENDESK_TICKET_CREATED")).toBe("Ticket created")
        expect(eventLabel("New Ticket Trigger", "ZENDESK_TICKET_CREATED")).toBe("New Ticket")
    })

    it("stands for a recent event that has no message, never the key", async () => {
        deliveries.list = [delivery({data: {event_key: "ZENDESK_TICKET_CREATED", event: {id: 1}}})]
        const [recent] = await loadRecentEvents("sub-1", "Ticket created")
        expect(recent.label).toBe("Ticket created")
    })
})
