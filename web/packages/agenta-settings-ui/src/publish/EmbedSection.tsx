import {useId, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import publishCatalog from "@agenta/i18n/catalogs/publish"
import {RowBadgeView} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {cn, LIFT} from "@agenta/ui/styles"
import {CollapseCaret} from "@agenta/ui/ui"

/**
 * One group of the embed settings. A closed one shows its value at the end of its line, or how
 * many of its values were refused. What it holds is built on first open and stays, so the preview
 * keeps its state.
 */
export const EmbedSection = ({
    title,
    summary,
    errors = 0,
    defaultOpen = false,
    testId,
    children,
}: {
    title: string
    summary?: string
    errors?: number
    defaultOpen?: boolean
    testId: string
    children: ReactNode
}) => {
    const t = useT(publishCatalog)
    const panelId = useId()
    const [open, setOpen] = useState(defaultOpen)
    return (
        <section className="flex min-w-0 flex-col" data-testid={testId}>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpen(!open)}
                className="flex min-h-6 w-full min-w-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-left font-[inherit] text-label font-medium text-muted-foreground hover:text-foreground focus-ring in-data-[part-size=phone]:min-h-11"
                data-testid={`${testId}-toggle`}
            >
                <span className={cn("shrink-0", LIFT.label)}>{title}</span>
                <CollapseCaret open={open} />
                {open ? null : (
                    <span className="ml-auto flex min-w-0 pl-2" data-testid={`${testId}-summary`}>
                        {errors ? (
                            <RowBadgeView
                                badge={{
                                    kind: "status",
                                    tone: "destructive",
                                    label: t("publish.errorCount", {count: errors}),
                                }}
                            />
                        ) : summary ? (
                            <span
                                className={cn(
                                    "truncate font-normal text-muted-foreground",
                                    LIFT.label,
                                )}
                            >
                                {summary}
                            </span>
                        ) : null}
                    </span>
                )}
            </button>
            <div id={panelId}>
                <HeightCollapse
                    open={open}
                    lazy
                    fade
                    contentClassName="flex min-w-0 flex-col gap-3 pt-1.5"
                >
                    {children}
                </HeightCollapse>
            </div>
        </section>
    )
}
