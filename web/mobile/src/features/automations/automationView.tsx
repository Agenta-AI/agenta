import {
    AutomationRunHistorySkeleton,
    AutomationViewSkeleton,
    type AutomationKind,
    type EventSelection,
} from "@agenta/automation-ui"
import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {ItemHeroSkeleton} from "@agenta/ui/composed"
import {lazyPaneContent, PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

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
    tab: "automations",
    apply: "on_save",
    Component: lazyPaneContent({
        load: () => import("./AutomationViewBody").then((m) => m.default),
        Loading: () => (
            <PaneBody>
                <AutomationViewSkeleton />
            </PaneBody>
        ),
    }),
})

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
    tab: "automations",
    apply: "on_save",
    Component: lazyPaneContent({
        load: () => import("./AutomationNewViewBody").then((m) => m.default),
        Loading: () => (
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
    tab: "automations",
    apply: "immediate",
    actionRow: false,
    Component: lazyPaneContent({
        load: () => import("./AutomationRunHistoryViewBody").then((m) => m.default),
        Loading: () => (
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
    /** The automation it belongs to, when the opener knows it before the run is read. */
    automationId?: string
    /** The agent it ran, when the opener knows: the run's chat may have no turn that names it. */
    agentId: string | null
    workspaceId: string
    projectId: string
}

export const automationRunView = defineView<AutomationRunViewParams>({
    id: "automations.run",
    tab: "automations",
    apply: "immediate",
    actionRow: false,
    Component: lazyPaneContent({
        load: () => import("./AutomationRunViewBody").then((m) => m.default),
        Loading: () => (
            <PaneBody>
                <ItemHeroSkeleton />
            </PaneBody>
        ),
    }),
})
