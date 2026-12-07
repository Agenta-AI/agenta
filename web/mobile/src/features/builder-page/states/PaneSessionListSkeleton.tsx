import {SkeletonRows} from "@agenta/ui/composed"

/** The Sessions pane tab's list while it loads: one-line rows, as loaded (STATE-02). */
export const PaneSessionListSkeleton = () => (
    <SkeletonRows count={6} className="gap-1" rowClassName="h-row-single" />
)
