import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"

import {LIFT} from "../../foundation/utils/lift"
import {ClearSearchButton} from "../controls/clear-search-button"

import {PART} from "./part-metrics"

export interface EmptyRowProps {
    /** The section's icon. None for a list that has no rows to show. */
    icon?: ReactNode
    children: string
    /** A docs page, as a link after the line. */
    docsHref?: string
    /** The line is about a search that found nothing: a Clear at its end. */
    onClearSearch?: () => void
}

/** An empty section: one line of help on a muted block. By type its only button is Clear. */
export function EmptyRow({icon, children, docsHref, onClearSearch}: EmptyRowProps) {
    const t = useT(uiControlsCatalog)
    return (
        <div
            data-slot="empty-row"
            className={`flex min-w-0 items-center rounded-md bg-muted text-muted-foreground ${PART.rowMeta} ${PART.rowPad} ${PART.row[1]}`}
        >
            {icon ? (
                <span
                    aria-hidden
                    className="flex size-6 shrink-0 items-center justify-center [&_svg]:size-4"
                >
                    {icon}
                </span>
            ) : null}
            <span className={`min-w-0 flex-1 ${LIFT.meta}`}>
                {children}
                {docsHref ? (
                    <>
                        {" "}
                        <a
                            href={docsHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-sm font-medium text-foreground no-underline focus-ring"
                        >
                            {t("ui.controls.learnMore")}
                        </a>
                    </>
                ) : null}
            </span>
            {onClearSearch ? <ClearSearchButton variant="ghost" onClear={onClearSearch} /> : null}
        </div>
    )
}
