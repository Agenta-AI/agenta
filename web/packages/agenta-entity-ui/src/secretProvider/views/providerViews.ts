/**
 * The model providers views, all with the target `project`. The bodies load on first open.
 *
 * - `providerListView`: the list. It writes nothing and opens the other views.
 * - `providerAddView`: the catalog. A picked row's form replaces it at the same depth, so Save
 *   goes back to the opener.
 * - `providerConnectionView`: one connection's form. Save writes the owner's connection.
 * - `builtinModelsView`: Agenta's own models. Read only.
 */
import {createElement} from "react"

import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "../../DrillInView/SchemaControls/agentTemplate/views/lazyView"

import {ProviderAddLoading} from "./ProviderCatalogSkeleton"
import {
    BuiltinModelsLoading,
    ProviderConnectionLoading,
    ProviderListLoading,
} from "./providerSkeletons"
import type {ProviderRequest} from "./useProviderRequest"

export interface ProviderListViewParams {
    /** The host runs prompts, not agents: API keys only; the organization's are shown, not usable. */
    runs?: "prompts"
}
export interface ProviderAddViewParams extends ProviderListViewParams {
    request?: ProviderRequest
}
export interface ProviderConnectionViewParams {
    /** The provider kind of the form (`openai`, `azure`, …). */
    kind: string
    /** The saved connection to edit. Absent for a new connection. */
    connectionId?: string
    request?: ProviderRequest
}
export interface BuiltinModelsViewParams {
    request?: ProviderRequest
}

export const providerListView = defineView<ProviderListViewParams>({
    id: "project.modelProviders",
    apply: "immediate",
    actionRow: false,
    Component: lazyView(() => import("./ProviderListViewBody"), createElement(ProviderListLoading)),
})

export const providerAddView = defineView<ProviderAddViewParams>({
    id: "project.modelProviders.add",
    parentCrumbOnly: true,
    apply: "immediate",
    actionRow: false,
    Component: lazyView(() => import("./ProviderAddViewBody"), createElement(ProviderAddLoading)),
})

export const providerConnectionView = defineView<ProviderConnectionViewParams>({
    id: "project.modelProviders.connection",
    parentCrumbOnly: true,
    apply: "on_save",
    Component: lazyView(
        () => import("./ProviderConnectionViewBody"),
        ({params}) => createElement(ProviderConnectionLoading, params),
    ),
})

export const builtinModelsView = defineView<BuiltinModelsViewParams>({
    id: "project.modelProviders.builtin",
    parentCrumbOnly: true,
    apply: "immediate",
    actionRow: false,
    Component: lazyView(
        () => import("./BuiltinModelsViewBody"),
        createElement(BuiltinModelsLoading),
    ),
})
