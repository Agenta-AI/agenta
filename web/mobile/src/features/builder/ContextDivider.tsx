import {useRef} from "react"

import {useT} from "@agenta/i18n"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import {SimpleTooltip} from "@agenta/ui/composed"
import type {Icon} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {useStickyUntilNext} from "./useStickyUntilNext"

const DIVIDER_SELECTOR = "[data-testid=builder-context-divider]"

/**
 * A divider across the chat, as a messenger draws a new day: the context the following messages
 * were sent with. One at the start, then one where the subject changes, or goes. It
 * sticks to the top while its messages scroll, and lets go while the next one is on screen.
 */
export const ContextDivider = ({
    text,
    icon: SubjectIcon,
    empty = false,
}: {
    text: string
    /** The mark of what the messages were sent about: an agent, an automation, a skill. */
    icon?: Icon
    /** The messages under it were sent with no subject: no mark. */
    empty?: boolean
}) => {
    const t = useT(builderContextCatalog)
    const label = empty ? text : `${t("builder.context.title")}: ${text}`
    const ref = useRef<HTMLDivElement>(null)
    const sticky = useStickyUntilNext(ref, DIVIDER_SELECTOR)
    return (
        <div
            ref={ref}
            data-testid="builder-context-divider"
            data-sticky={sticky}
            role="separator"
            aria-label={label}
            // mb-6 matches the pb-6 that ends the turn above, so the gaps on both sides are equal.
            className={cn(
                "mb-6 flex w-full min-w-0 items-center gap-3 bg-background py-2",
                sticky && "sticky top-0 z-10",
            )}
        >
            <span aria-hidden className="h-px min-w-4 flex-1 bg-border-muted" />
            <SimpleTooltip title={label}>
                <span className="flex min-w-0 max-w-[80%] items-center gap-1.5 text-meta text-muted-foreground">
                    {empty || !SubjectIcon ? null : (
                        <SubjectIcon aria-hidden size={12} className="shrink-0" />
                    )}
                    <span className="truncate">{text}</span>
                </span>
            </SimpleTooltip>
            <span aria-hidden className="h-px min-w-4 flex-1 bg-border-muted" />
        </div>
    )
}
