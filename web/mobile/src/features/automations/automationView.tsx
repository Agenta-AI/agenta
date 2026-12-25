import {
    AutomationRunHistorySkeleton,
    AutomationViewSkeleton,
    type AutomationKind,
    type EventSelection,
} from "@agenta/automation-ui"
import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {ItemHeroSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"
import dynamic from "next/dynamic"

interface AutomationAddress {
    automationId: string
    workspaceId: string
    projectId: string
}

/**
 * Where an automation shows. "pane": beside the agent it runs. "tab": it is the whole tab. "page":
 * its own page, where it can also move to another agent.
 */
export type AutomationPlace = "pane" | "tab" | "page"

export interface AutomationViewParams extends AutomationAddress {
    place: AutomationPlace
    /** Open the run history over it at once, so Back returns to the automation. */
    openRuns?: boolean
}

/** Save writes the automation, not a version of the agent. The view stays open after Save. */
export const automationView = defineView<AutomationViewParams>({
    id: "automations.automation",
    apply: "on_save",
    Component: dynamic(() => import("./AutomationViewBody"), {
        ssr: false,
        loading: () => (
            <PaneBody>
                <AutomationViewSkeleton />
            </PaneBody>
        ),
    }),
})

/** The agent a new automation runs. */
export type NewAutomationAgent =
    /** The open agent, with its references as `data.references` stores them. */
    | {
          kind: "bound"
          revisionId: string
          references: Record<string, {id?: string; slug?: string}>
      }
    | {kind: "pick"; agentId: string | null}

export interface AutomationNewViewParams {
    kind: AutomationKind
    agent: NewAutomationAgent
    event?: EventSelection
    /** Runs before the view closes over the automation it made. */
    onCreated?: (automationId: string) => void
}

export const automationNewView = defineView<AutomationNewViewParams>({
    id: "automations.new",
    apply: "on_save",
    Component: dynamic(() => import("./AutomationNewViewBody"), {
        ssr: false,
        loading: () => (
            <PaneBody>
                <AutomationViewSkeleton />
            </PaneBody>
        ),
    }),
})

export interface AutomationRunHistoryViewParams extends AutomationAddress {
    place: AutomationPlace
    /** The automation under it has unsaved settings: "Run now" waits for a save. */
    unsavedSettings: boolean
}

/** It writes nothing, so it has no footer. */
export const automationRunHistoryView = defineView<AutomationRunHistoryViewParams>({
    id: "automations.runHistory",
    apply: "immediate",
    actionRow: false,
    Component: dynamic(() => import("./AutomationRunHistoryViewBody"), {
        ssr: false,
        loading: () => (
            <PaneBody>
                <AutomationRunHistorySkeleton />
            </PaneBody>
        ),
    }),
})

export interface AutomationRunViewParams {
    runId: string
    /** The run as a list has it, to show at once. */
    run?: TriggerDelivery
    /** The agent it ran, when the opener knows: the run's chat may have no turn that names it. */
    agentId: string | null
    workspaceId: string
    projectId: string
}

export const automationRunView = defineView<AutomationRunViewParams>({
    id: "automations.run",
    apply: "immediate",
    actionRow: false,
    Component: dynamic(() => import("./AutomationRunViewBody"), {
        ssr: false,
        loading: () => (
            <PaneBody>
                <ItemHeroSkeleton />
            </PaneBody>
        ),
    }),
})
