import type {ReactNode} from "react"

import {usePassesFocusOut} from "../../foundation/hooks/usePassesFocusOut"
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "../../primitives/empty"
import {ClearSearchButton} from "../controls/clear-search-button"
import {LoadingButton} from "../controls/loading-button"

export interface BlockAction {
    label: string
    icon?: ReactNode
    onSelect: () => void
    busy?: boolean
    /** The one thing to do here: a filled button. Default: outline. */
    tone?: "primary"
    /** Why the button cannot run now. */
    disabledReason?: string
}

/** For a search that found nothing: "Clear search", and the focus goes back to the field. */
export interface ClearSearchAction {
    clearSearch: () => void
}

export interface EmptyBlockProps {
    icon: ReactNode
    title: string
    description?: string
    action?: BlockAction | ClearSearchAction
}

/** An empty view: a 40px Mark, a title, one line and at most one button. */
export function EmptyBlock({icon, title, description, action}: EmptyBlockProps) {
    const ref = usePassesFocusOut<HTMLDivElement>()
    return (
        <Empty ref={ref} className="gap-3 py-10">
            <EmptyHeader className="max-w-70">
                <EmptyMedia variant="icon" className="mb-1">
                    {icon}
                </EmptyMedia>
                <EmptyTitle className="text-body font-medium leading-5">{title}</EmptyTitle>
                {description ? (
                    <EmptyDescription className="text-label font-normal leading-5">
                        {description}
                    </EmptyDescription>
                ) : null}
            </EmptyHeader>
            {action ? (
                <EmptyContent>
                    {"clearSearch" in action ? (
                        <ClearSearchButton onClear={action.clearSearch} />
                    ) : (
                        <LoadingButton
                            variant={action.tone === "primary" ? "default" : "outline"}
                            size="sm"
                            loading={action.busy}
                            disabledReason={action.disabledReason}
                            onClick={action.onSelect}
                        >
                            {action.icon}
                            {action.label}
                        </LoadingButton>
                    )}
                </EmptyContent>
            ) : null}
        </Empty>
    )
}
