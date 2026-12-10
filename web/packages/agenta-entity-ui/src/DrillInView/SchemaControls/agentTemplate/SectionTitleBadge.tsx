/**
 * SectionTitleBadge
 *
 * The short pill rendered next to a config section title for a blocking case the user must
 * resolve ("No model", "Unavailable", "Connect key"), or a container's note ("Changed by the
 * builder", `info`). Kept terse so it never crowds the title —
 * the section shell truncates the title and keeps the badge `shrink-0`.
 *
 * Presentational: tone in, pill out. The tone matches the section header's indicator tone.
 */
import {cn} from "@agenta/ui/styles"

export type SectionTitleBadgeTone = "warning" | "error" | "info"

export interface SectionTitleBadgeProps {
    label: string
    tone: SectionTitleBadgeTone
    className?: string
}

const TONE_CLASS: Record<SectionTitleBadgeTone, string> = {
    error: "bg-destructive/10 text-destructive",
    warning: "bg-warning/10 text-warning",
    info: "bg-info/10 text-info",
}

export const SectionTitleBadge = ({label, tone, className}: SectionTitleBadgeProps) => (
    <span
        className={cn(
            "whitespace-nowrap rounded-md px-2 py-0.5 text-meta font-medium leading-none",
            TONE_CLASS[tone],
            className,
        )}
    >
        {label}
    </span>
)
