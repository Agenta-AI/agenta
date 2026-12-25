import type {StoryScope} from "../../.storybook/decorators/withAgentaData"
import {
    triggerSchedule,
    triggerSectionIds,
    triggerSectionQueries,
    triggerSubscription,
} from "../gatewayTrigger"

/**
 * The Automations tab of "Support triage": the weekday schedule "Daily summary" and the Zendesk
 * app trigger "New Zendesk ticket".
 */

/**
 * The shared trigger fixture keys the three list queries without the project id; the list hooks
 * now key them by project. Add it, so the cache entries are the ones the hooks read.
 */
function withProjectKeys(scope: StoryScope, entries: ReturnType<typeof triggerSectionQueries>) {
    const listed = new Set(["subscriptions", "schedules", "connections"])
    return entries.map(([key, value]) =>
        key.length === 2 && key[0] === "triggers" && listed.has(String(key[1]))
            ? ([[...key, scope.projectId], value] as (typeof entries)[number])
            : ([key, value] as (typeof entries)[number]),
    )
}

/** Both automations. `long` gives the schedule a name longer than one row. */
export function automationTabQueries(scope: StoryScope, opts?: {long?: boolean}) {
    const ids = triggerSectionIds(scope)
    return withProjectKeys(
        scope,
        triggerSectionQueries(scope, {
            integrationName: "Zendesk",
            schedules: [
                triggerSchedule(ids, {
                    id: scope.id("sch-daily-summary"),
                    name: opts?.long
                        ? "Daily summary of yesterday's billing and account tickets for the ops channel"
                        : "Daily summary",
                    cron: "0 9 * * 1-5",
                    message: "Summarize yesterday's support tickets and post the digest to #ops.",
                }),
            ],
            subscriptions: [
                triggerSubscription(ids, {
                    id: scope.id("sub-zendesk"),
                    name: "New Zendesk ticket",
                    eventKey: "ZENDESK_TICKET_CREATED",
                }),
            ],
        }),
    )
}

/** No automation on the agent. */
export function noAutomationQueries(scope: StoryScope) {
    return withProjectKeys(scope, triggerSectionQueries(scope, {integrationName: "Zendesk"}))
}

/** The story args that scope the list to the fixture agent. */
export const automationTabArgs = (scope: StoryScope) => ({
    revisionId: triggerSectionIds(scope).revisionId,
})
