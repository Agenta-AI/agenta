/**
 * Gateway-tool entity UI.
 *
 * Atom-driven drawers and presentational components for browsing
 * integrations, managing connections, and executing tools. State and data
 * come from `@agenta/entities/gatewayTool`; this layer is purely the UI.
 */

export {default as CatalogDrawer} from "./drawers/CatalogDrawer"
export {default as ConnectDrawer} from "./drawers/ConnectDrawer"
export {
    integrationConnectView,
    type IntegrationConnectViewParams,
} from "../DrillInView/SchemaControls/agentTemplate/views/integrationConnectView"
export {
    IntegrationCatalogPage,
    type IntegrationCatalogControls,
    type IntegrationCatalogYours,
} from "../DrillInView/SchemaControls/agentTemplate/IntegrationCatalogPage"
export {
    categoryLabel,
    type CategorySelection,
} from "../DrillInView/SchemaControls/agentTemplate/integrationCatalogFilters"
export type {ConnectionAction} from "./components/ConnectionActionDialog"

export {default as ConnectionStatusBadge} from "./components/ConnectionStatusBadge"
export {FinishConnectionDialog} from "./components/FinishConnectionDialog"
export {useRefreshToolConnection} from "./hooks/useRefreshToolConnection"
export {
    default as SchemaForm,
    type SchemaFormHandle,
    type StepInfo,
    formatReviewValue,
} from "./components/SchemaForm"
export {
    ChipsInput,
    DateTimeInput,
    MultiSelect,
    SelectControl,
} from "./components/schemaFormControls"
export {useDirectToolConnect, type DirectConnectInput} from "./hooks/useDirectToolConnect"
