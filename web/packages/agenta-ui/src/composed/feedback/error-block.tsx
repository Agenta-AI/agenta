import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ArrowClockwiseIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {usePassesFocusOut} from "../../foundation/hooks/usePassesFocusOut"
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "../../primitives/empty"
import {LoadingButton} from "../controls/loading-button"

export interface ErrorBlockProps {
    /** What failed: "Could not load skills". */
    title: string
    description?: string
    onRetry?: () => void
    /** The retry runs: the button keeps its width. */
    retrying?: boolean
}

/** A view of the pane that did not load. It takes the place of the content. */
export function ErrorBlock({title, description, onRetry, retrying}: ErrorBlockProps) {
    const t = useT(commonCatalog)
    const ref = usePassesFocusOut<HTMLDivElement>()
    return (
        <Empty ref={ref} role="alert" className="gap-4 px-4 py-8">
            <EmptyHeader className="max-w-70 gap-1">
                <EmptyMedia variant="icon" className="bg-muted">
                    <WarningCircleIcon />
                </EmptyMedia>
                <EmptyTitle className="text-body font-medium leading-5">{title}</EmptyTitle>
                {description ? (
                    <EmptyDescription className="text-detail leading-5 in-data-[phone-scale]:leading-4.5">
                        {description}
                    </EmptyDescription>
                ) : null}
            </EmptyHeader>
            {onRetry ? (
                <EmptyContent>
                    <LoadingButton variant="outline" size="sm" loading={retrying} onClick={onRetry}>
                        <ArrowClockwiseIcon aria-hidden data-icon="inline-start" />
                        {t("common.retry")}
                    </LoadingButton>
                </EmptyContent>
            ) : null}
        </Empty>
    )
}
