import {useMemo} from "react"

import {
    hostedSubscriptionFamilies,
    subscriptionPairsFrom,
    type SubscriptionPair,
} from "@agenta/entities/secret"
import {
    SUBSCRIPTION_STATUS_QUERY_HARNESS,
    subscriptionStatusQueryAtomFamily,
} from "@agenta/entities/workflow"
import {useAtomValue} from "jotai"

import {useProviderOwners} from "./views/providerOwners"

const NONE: SubscriptionPair[] = []

/** The logins the deployment mounts, one per subscription and harness. A cloud has none. */
export const useMountedSubscriptions = (): {pairs: SubscriptionPair[]; pending: boolean} => {
    const status = useAtomValue(
        subscriptionStatusQueryAtomFamily(SUBSCRIPTION_STATUS_QUERY_HARNESS),
    )
    const harnesses = status.data?.harnesses
    const [{connections}] = useProviderOwners()
    const pairs = useMemo(
        () =>
            subscriptionPairsFrom(harnesses, hostedSubscriptionFamilies([...connections])) ?? NONE,
        [harnesses, connections],
    )
    return {pairs, pending: status.isPending}
}
