import {useCallback, useMemo} from "react"

import {
    useTriggerSchedules,
    useTriggerSubscriptions,
    type TriggerSchedule,
    type TriggerSubscription,
} from "@agenta/entities/gatewayTrigger"
import {
    agentWorkflowsListQueryStateAtom,
    workflowQueryAtomFamily,
    workflowRevisionRefsByVariantAtomFamily,
    workflowRevisionsQueryAtomFamily,
    type Workflow,
} from "@agenta/entities/workflow"
import {firstReadFailed} from "@agenta/shared/utils"
import {atom, useAtomValue} from "jotai"

import {matchesAutomationSearch} from "./automationListView"
import {agentBindingLookup, toAutomation, type Automation} from "./automationModel"

/**
 * The automations list — both trigger endpoints merged into one, newest first.
 *
 * Same merge the agent overview's next-triggers section does: two independent queries, one
 * ordering. `search` filters the resolved rows in place (name, description, agent name) rather
 * than refetching — neither endpoint takes a text query, and both lists are already client-side.
 *
 * Every `agentId` here is the agent's WORKFLOW id, even when the trigger binds only a variant or
 * a revision — the leaf id is resolved to its workflow before anything reads the row, so the
 * label, the search, the agent filter and the agent grouping all key the same roster.
 */
export const useAutomations = (search?: string) => {
    const {
        schedules,
        isLoading: schedulesLoading,
        failed: schedulesFailed,
        retrying: schedulesRetrying,
        error: schedulesError,
        refetch: refetchSchedules,
    } = useTriggerSchedules()
    const {
        subscriptions,
        isLoading: subscriptionsLoading,
        failed: subscriptionsFailed,
        retrying: subscriptionsRetrying,
        error: subscriptionsError,
        refetch: refetchSubscriptions,
    } = useTriggerSubscriptions()
    // Agent names are the third thing people search by; the roster query is already warm from
    // the nav rail, so reading it here costs nothing.
    const agentsQuery = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agentNames = useMemo(
        () =>
            new Map(
                (agentsQuery.data ?? []).map((agent: Workflow) => [
                    agent.id,
                    agent.name || agent.slug || "",
                ]),
            ),
        [agentsQuery.data],
    )

    const bindings = useBoundAgentIds(schedules, subscriptions)
    const {resolveAgentId, retry: retryBindings} = bindings

    const automations = useMemo<Automation[]>(() => {
        const merged = [
            ...schedules.map((schedule) => toAutomation(schedule, "schedule")),
            ...subscriptions.map((subscription) => toAutomation(subscription, "event")),
        ]
            // An unsettled binding keeps its leaf id; `agentsReady` stays false, so no row reads it.
            .map((automation) => ({
                ...automation,
                agentId: resolveAgentId(automation.agentId) ?? automation.agentId,
            }))
            .sort((a, b) => (b.raw.created_at ?? "").localeCompare(a.raw.created_at ?? ""))

        const term = search?.trim()
        if (!term) return merged
        return merged.filter((automation) =>
            matchesAutomationSearch(automation, term, agentNames.get(automation.agentId ?? "")),
        )
    }, [agentNames, resolveAgentId, schedules, search, subscriptions])

    const refetch = useCallback(() => {
        void refetchSchedules()
        void refetchSubscriptions()
        retryBindings()
    }, [refetchSchedules, refetchSubscriptions, retryBindings])

    return {
        automations,
        isLoading: schedulesLoading || subscriptionsLoading,
        /** A list did not load. Stays true while Retry runs, so test it before `isLoading`. */
        failed: schedulesFailed || subscriptionsFailed,
        retrying: schedulesRetrying || subscriptionsRetrying || bindings.retrying,
        error: schedulesError ?? subscriptionsError,
        refetch,
        agentNames,
        /** False until every row's agent can be named: an unsettled binding is not unknown. */
        agentsReady: !agentsQuery.isPending && !bindings.pending && !bindings.failed,
        /** The lookup of some row's agent failed. `refetch` runs it again. */
        bindingsFailed: bindings.failed,
        /** Whether the lookup of this bound id failed. */
        bindingFailed: bindings.hasFailed,
        /**
         * The workflow id behind a bound id; the id itself when it needs no lookup or resolves
         * to nothing; null while its lookup is pending or failed — an id that cannot be trusted.
         */
        resolveAgentId,
    }
}

/**
 * Workflow ids for the triggers that bind a variant or a revision instead of the agent itself.
 *
 * Read through the workflow entity's own per-id queries — a variant's revision list names its
 * revisions, and a revision names its workflow — so nothing here is fetched twice, and a
 * revision the list already primed costs no request at all. Unresolved ids are few (the UI
 * always writes the artifact), so one read per id is the right size.
 */
function useBoundAgentIds(schedules: TriggerSchedule[], subscriptions: TriggerSubscription[]) {
    const lookups = useMemo(() => {
        const byId = new Map<string, {kind: "variant" | "revision"; id: string}>()
        for (const trigger of [...schedules, ...subscriptions]) {
            const lookup = agentBindingLookup(trigger.data?.references)
            if (lookup) byId.set(lookup.id, lookup)
        }
        return byId
    }, [schedules, subscriptions])

    // Settled lookups only: a failed one must not seed the draft with a leaf id that Save writes back.
    const resolvedAtom = useMemo(
        () =>
            atom((get) => {
                const ids = new Map<string, string | null>()
                const failed = new Map<string, () => unknown>()
                let pending = false
                let retrying = false
                for (const {kind, id} of lookups.values()) {
                    let revisionId: string | null = id
                    if (kind === "variant") {
                        const query = get(workflowRevisionsQueryAtomFamily(id))
                        if (query.isError || firstReadFailed(query)) {
                            failed.set(id, query.refetch)
                            retrying ||= query.isFetching
                            continue
                        }
                        if (query.isPending) {
                            pending = true
                            continue
                        }
                        // Newest first; any revision of the variant names the same workflow.
                        revisionId = get(workflowRevisionRefsByVariantAtomFamily(id))[0]?.id ?? null
                        if (!revisionId) {
                            ids.set(id, null)
                            continue
                        }
                    }
                    const revision = get(workflowQueryAtomFamily(revisionId))
                    if (revision.isError || firstReadFailed(revision)) {
                        failed.set(id, revision.refetch)
                        retrying ||= revision.isFetching
                        continue
                    }
                    if (revision.isPending) {
                        pending = true
                        continue
                    }
                    ids.set(id, revision.data?.workflow_id ?? null)
                }
                return {ids, failed, pending, retrying}
            }),
        [lookups],
    )
    const resolved = useAtomValue(resolvedAtom)

    const resolveAgentId = useCallback(
        (agentId: string | null): string | null => {
            if (!agentId || !lookups.has(agentId)) return agentId
            if (!resolved.ids.has(agentId)) return null
            return resolved.ids.get(agentId) || agentId
        },
        [lookups, resolved.ids],
    )

    const {failed} = resolved
    const hasFailed = useCallback((id: string) => failed.has(id), [failed])
    const retry = useCallback(() => failed.forEach((refetch) => void refetch()), [failed])

    return {
        resolveAgentId,
        pending: resolved.pending,
        failed: failed.size > 0,
        retrying: resolved.retrying,
        hasFailed,
        retry,
    }
}
