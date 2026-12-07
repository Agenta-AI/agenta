import {SkeletonRows} from "@agenta/ui/composed"

/** "Your agents" while the agent list loads: two-line rows, as loaded (STATE-02). */
export const HomeAgentsSkeleton = ({count}: {count: number}) => (
    <SkeletonRows count={count} className="gap-2" rowClassName="h-row-double" />
)
