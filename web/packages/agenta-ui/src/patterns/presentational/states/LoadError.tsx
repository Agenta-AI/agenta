import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import loadErrorCatalog from "@agenta/i18n/catalogs/ui.loadError"
import {ArrowClockwiseIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {cn} from "../../../foundation/utils/cn"
import {Button} from "../../../primitives/button"
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "../../../primitives/empty"

export interface LoadErrorProps {
    /** What failed: "Could not load skills". */
    title: ReactNode
    description?: ReactNode
    /** Present ⇒ a Try again button. */
    onRetry?: () => void
    retryLabel?: ReactNode
    /** Solid border, for when the state replaces the results outright. */
    framed?: boolean
    className?: string
}

/** A fetch that never answered — never an empty state, since "nothing here" is a claim. */
export const LoadError = ({
    title,
    description: descriptionProp,
    onRetry,
    retryLabel: retryLabelProp,
    framed = false,
    className,
}: LoadErrorProps) => {
    const t = useT(loadErrorCatalog, commonCatalog)
    const description = descriptionProp ?? t("ui.loadError.loadError")
    const retryLabel = retryLabelProp ?? t("common.tryAgain")
    return (
        <Empty
            role="alert"
            className={cn("py-14", framed && "border border-solid border-border", className)}
        >
            <EmptyHeader>
                <EmptyMedia variant="icon" className="bg-destructive/10 text-destructive">
                    <WarningCircleIcon />
                </EmptyMedia>
                <EmptyTitle>{title}</EmptyTitle>
                {description ? <EmptyDescription>{description}</EmptyDescription> : null}
            </EmptyHeader>
            {onRetry ? (
                <EmptyContent>
                    <Button variant="outline" size="sm" onClick={onRetry}>
                        <ArrowClockwiseIcon />
                        {retryLabel}
                    </Button>
                </EmptyContent>
            ) : null}
        </Empty>
    )
}

export default LoadError
