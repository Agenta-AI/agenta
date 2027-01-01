import type {ReactNode} from "react"

import {usePassesFocusOut} from "../../foundation/hooks/usePassesFocusOut"
import {cn} from "../../foundation/utils/cn"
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
    /** None for a result under a form: the text sits right below it. */
    icon?: ReactNode
    title: string
    description?: string
    action?: BlockAction | ClearSearchAction
}

/** An empty view: a 40px Mark, a title, one line and at most one button. A search with no result sits under its field. */
export function EmptyBlock({icon, title, description, action}: EmptyBlockProps) {
    const ref = usePassesFocusOut<HTMLDivElement>()
    // 36px under the search field (16px of the body and its own 20px), not in the middle.
    const below = !icon || Boolean(action && "clearSearch" in action)
    return (
        <Empty ref={ref} className={cn("gap-4 px-4", below ? "flex-none pt-5 pb-8" : "py-8")}>
            <EmptyHeader className="max-w-70 gap-1">
                {icon ? (
                    <EmptyMedia variant="icon" className="bg-muted">
                        {icon}
                    </EmptyMedia>
                ) : null}
                <EmptyTitle className="text-body font-medium leading-5">{title}</EmptyTitle>
                {description ? (
                    <EmptyDescription className="text-detail leading-5 in-data-[phone-scale]:leading-4.5">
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
                            {action.icon ? (
                                <span data-icon="inline-start" className="flex">
                                    {action.icon}
                                </span>
                            ) : null}
                            {action.label}
                        </LoadingButton>
                    )}
                </EmptyContent>
            ) : null}
        </Empty>
    )
}
