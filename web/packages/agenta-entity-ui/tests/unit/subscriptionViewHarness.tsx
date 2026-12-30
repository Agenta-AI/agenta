/** Mounts one subscription view in a view stack, the way a drawer host opens it. */
import {useEffect, type ReactNode} from "react"

import type {ProviderConnection} from "@agenta/entities/secret"
import {ViewStackHost, useViewStack} from "@agenta/ui/view-stack"

import type {OrganizationConnectionScope} from "../../src/secretProvider/OrganizationProjectsSection"
import {ProviderOwnersContext} from "../../src/secretProvider/views/providerOwners"
import {subscriptionViewFor} from "../../src/secretProvider/views/subscriptionViews"

const Open = ({provider, connectionId}: {provider: string; connectionId?: string}) => {
    const stack = useViewStack()
    useEffect(() => {
        void stack.open(subscriptionViewFor(provider), {provider, connectionId}, {kind: "project"})
    }, [])
    return <span>{`depth:${stack.depth}`}</span>
}

export const SubscriptionViewStage = ({
    provider,
    connection,
    organization,
    wrap = (node) => node,
}: {
    provider: string
    connection: ProviderConnection | null
    organization?: OrganizationConnectionScope
    wrap?: (node: ReactNode) => ReactNode
}) => (
    <ProviderOwnersContext.Provider
        value={[
            organization
                ? {kind: "organization", connections: connection ? [connection] : [], organization}
                : {kind: "project", connections: connection ? [connection] : []},
        ]}
    >
        {wrap(
            <ViewStackHost>
                <Open provider={provider} connectionId={connection?.id} />
            </ViewStackHost>,
        )}
    </ProviderOwnersContext.Provider>
)

/** The view bodies load on first open; load them once so no test waits on the import. */
export const loadSubscriptionViews = () =>
    Promise.all([
        import("../../src/secretProvider/views/SubscriptionSignInViewBody"),
        import("../../src/secretProvider/views/SubscriptionTokenViewBody"),
    ])
