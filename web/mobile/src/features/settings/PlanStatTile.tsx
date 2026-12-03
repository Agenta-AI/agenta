import type {ReactNode} from "react"

import {AnalyticsCard} from "@agenta/observability-ui/analytics"

import {AnimatedNumber} from "@/components/AnimatedNumber"

export const PlanStatTile = ({
    label,
    value,
    note,
    action,
}: {
    label: ReactNode
    value: string
    note: ReactNode
    action?: ReactNode
}) => (
    <AnalyticsCard
        className="min-h-27"
        title={label}
        value={<AnimatedNumber value={value} />}
        note={
            <span className="flex items-center justify-between gap-2">
                <span className="truncate">{note}</span>
                {action}
            </span>
        }
    />
)
