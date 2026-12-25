import type {ReactNode} from "react"

import {Badge, type BadgeVariant} from "../../primitives/badge"
import {ScopeChip, type ScopeChipProps} from "../controls/scope-chip"

import {SimpleTooltip} from "./simple-tooltip"

export type BadgeTone = BadgeVariant

/** What a row or a label can say about itself in one word. */
export type RowBadge =
    | {kind: "status"; tone: BadgeTone; label: string; icon?: ReactNode; tooltip?: string}
    | {kind: "scope"; scope: ScopeChipProps}

export function RowBadgeView({badge}: {badge: RowBadge}) {
    if (badge.kind === "scope") return <ScopeChip {...badge.scope} />
    return (
        <SimpleTooltip title={badge.tooltip}>
            <Badge variant={badge.tone} icon={badge.icon} className="max-w-32 shrink-0 min-w-0">
                <span className="truncate">{badge.label}</span>
            </Badge>
        </SimpleTooltip>
    )
}
