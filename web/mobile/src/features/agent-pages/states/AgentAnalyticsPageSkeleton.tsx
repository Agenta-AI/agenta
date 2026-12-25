import {AgentPageSkeleton} from "./AgentPageSkeleton"
import {AnalyticsBodySkeleton} from "./AnalyticsBodySkeleton"

/** The agent's Analytics page while its code loads: the filter row and the cards, as it draws them. */
export const AgentAnalyticsPageSkeleton = () => (
    <AgentPageSkeleton>
        <AnalyticsBodySkeleton />
    </AgentPageSkeleton>
)
