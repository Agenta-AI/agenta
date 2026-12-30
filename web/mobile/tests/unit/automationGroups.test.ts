import type {Automation} from "@agenta/automation-ui"
import {describe, expect, it} from "vitest"

import {eventGroups} from "../../../packages/agenta-automation-ui/src/list/automationGroups"

const event = (id: string, connectionId: string | null) => ({id, connectionId}) as Automation
const apps: Record<string, {integrationKey: string; label: string; account: string}> = {
    slackA: {integrationKey: "slack", label: "Slack", account: "acme"},
    slackB: {integrationKey: "slack", label: "Slack", account: "beta"},
    github: {integrationKey: "github", label: "GitHub", account: "acme"},
}
const groups = (...events: Automation[]) =>
    eventGroups(events, ((id: string | null) => (id ? (apps[id] ?? null) : null)) as never).map(
        ({label, automations}) => [label, automations.map(({id}) => id)],
    )

describe("the groups of app triggers", () => {
    it("are one group while each app has one account", () => {
        expect(groups(event("1", "slackA"), event("2", "github"))).toEqual([[null, ["2", "1"]]])
    })

    it("name the account of an app that has two", () => {
        expect(groups(event("1", "slackB"), event("2", "github"), event("3", "slackA"))).toEqual([
            ["GitHub", ["2"]],
            ["Slack · acme", ["3"]],
            ["Slack · beta", ["1"]],
        ])
    })

    it("keep a trigger whose connection is gone", () => {
        const shown = groups(event("1", "slackA"), event("2", "slackB"), event("3", "gone"))
        expect(shown.flatMap(([, ids]) => ids).sort()).toEqual(["1", "2", "3"])
    })
})
