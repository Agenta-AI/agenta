import type {ReactNode} from "react"

import {Badge, type BadgeVariant} from "../../primitives/badge"
import {ScopeChip, type ScopeChipProps} from "../controls/scope-chip"

import {SimpleTooltip} from "./simple-tooltip"

export type BadgeTone = BadgeVariant

/** What a row or a label can say about itself in one word. */
export type RowBadge =
    | {kind: "status"; tone: BadgeTone; label: string; icon?: ReactNode; tooltip?: string}
    | {kind: "scope"; scope: ScopeChipProps}

export function RowBadgeView({
    badge,
    roomy = false,
}: {
    badge: RowBadge
    /** Beside a short label: it takes the free room, and is cut before the label. Else 128px at most. */
    roomy?: boolean
}) {
    if (badge.kind === "scope") return <ScopeChip {...badge.scope} />
    return (
        <SimpleTooltip title={badge.tooltip}>
            <Badge
                variant={badge.tone}
                icon={badge.icon}
                className={roomy ? "min-w-12 shrink-999" : "max-w-32 min-w-0 shrink-0"}
            >
                <span className="truncate">{badge.label}</span>
            </Badge>
        </SimpleTooltip>
    )
}
