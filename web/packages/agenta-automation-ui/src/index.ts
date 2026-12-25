/**
 * @agenta/automation-ui: the automations surface, as parts a host's pane views and pages use.
 *
 * An automation is a schedule or an event subscription: two entities on two endpoints that a
 * reader has no reason to tell apart. `Automation` is the shape both map onto.
 *
 * Host-free: nothing here imports a router, an app shell or a chat session.
 */

export * from "./automationModel"
export * from "./automationListView"
export * from "./runModel"
export * from "./runPersonNotice"

export {useAutomations} from "./useAutomations"
export {useAutomationEditor} from "./useAutomationEditor"
export {useAutomationCreate, defaultAutomationName} from "./useAutomationCreate"
export {useSavedAutomation} from "./useSavedAutomation"
export {useRunPersonNotice} from "./useRunPersonNotice"

export {AutomationList, type AutomationListLoad} from "./list/AutomationList"
export {LAST_RUN_MIN_WIDTH, type AutomationListPage} from "./list/AutomationPageGroups"
export {AutomationGroup} from "./list/AutomationGroup"
export {AutomationCards} from "./list/AutomationCards"
export {AutomationNoMatch} from "./list/AutomationNoMatch"
export type {AutomationRowHost, RunNowMode} from "./list/AutomationRow"
export {useAgentAutomations, type AgentReadFailure} from "./list/useAgentAutomations"
export {useAutomationRowActions} from "./list/useAutomationRowActions"
export {AutomationDeleteDialog} from "./AutomationDeleteDialog"

export {AutomationDetailBody} from "./AutomationDetailBody"
export {AutomationCreateBody} from "./AutomationCreateBody"
export {AutomationViewSkeleton} from "./AutomationViewSkeleton"
export {AutomationRunHistory, AutomationRunHistorySkeleton} from "./runs/AutomationRunHistory"
export {AutomationRunBody} from "./runs/AutomationRunBody"

export {triggerCatalogView} from "./catalog/triggerCatalogViews"
export type {EventSelection} from "./pickers/EventPickerPanel"
export {useRecentAutomationRuns} from "./useAutomationRuns"
