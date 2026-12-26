/**
 * The subscription views, with the target `project`. They sign in the owner that
 * `ProviderOwnersContext` names, the project by default.
 *
 * - `subscriptionSignInView`: the device sign-in (ChatGPT). With `start` it starts at once. It goes
 *   back by itself when the sign-in arrives; leaving it cancels the sign-in and stops the poll.
 * - `subscriptionTokenView`: the pasted token (Claude). "Connect" stores the token.
 * - `mountedSubscriptionView`: a login the deployment mounts: which of its models the picker offers.
 */
import {createElement} from "react"

import {subscriptionConnectMethod, type ProviderConnection} from "@agenta/entities/secret"
import {defineView, type ViewDef} from "@agenta/ui/view-stack"

import {lazyView} from "../../DrillInView/SchemaControls/agentTemplate/views/lazyView"

import {
    MountedSubscriptionLoading,
    SubscriptionSignInLoading,
    SubscriptionTokenLoading,
} from "./providerSkeletons"
import type {ProviderRequest} from "./useProviderRequest"

export interface SubscriptionViewParams {
    /** The subscription product (`chatgpt`, `claude`). */
    provider: string
    /** The saved connection. Absent: the owner's connection for the product, if it has one. */
    connectionId?: string
    /** Opened by a Connect action: the sign-in starts at once. Else it waits for a click. */
    start?: boolean
    request?: ProviderRequest
}

export interface MountedSubscriptionViewParams {
    pairKey: string
}

export const subscriptionSignInView = defineView<SubscriptionViewParams>({
    id: "project.modelProviders.subscriptionSignIn",
    parentCrumbOnly: true,
    apply: "immediate",
    actionRow: false,
    Component: lazyView(
        () => import("./SubscriptionSignInViewBody"),
        ({params}) => createElement(SubscriptionSignInLoading, params),
    ),
})

export const subscriptionTokenView = defineView<SubscriptionViewParams>({
    id: "project.modelProviders.subscriptionToken",
    parentCrumbOnly: true,
    apply: "on_save",
    Component: lazyView(
        () => import("./SubscriptionTokenViewBody"),
        ({params}) => createElement(SubscriptionTokenLoading, params),
    ),
})

export const mountedSubscriptionView = defineView<MountedSubscriptionViewParams>({
    id: "project.modelProviders.mountedSubscription",
    parentCrumbOnly: true,
    apply: "immediate",
    actionRow: false,
    Component: lazyView(
        () => import("./MountedSubscriptionViewBody"),
        createElement(MountedSubscriptionLoading),
    ),
})

/** The view that signs in a subscription product: a pasted token, else the device sign-in. */
export const subscriptionViewFor = (provider: string): ViewDef<SubscriptionViewParams> =>
    subscriptionConnectMethod(provider) === "token" ? subscriptionTokenView : subscriptionSignInView

/** The view and params that open one subscription connection. */
export const subscriptionViewOf = (
    connection: ProviderConnection,
): {view: ViewDef<SubscriptionViewParams>; params: SubscriptionViewParams} => {
    const provider = connection.subscription?.provider ?? ""
    return {view: subscriptionViewFor(provider), params: {provider, connectionId: connection.id}}
}
