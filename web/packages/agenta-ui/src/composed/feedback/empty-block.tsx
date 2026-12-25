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

export interface EmptyBlockProps {
    icon: ReactNode
    title: string
    description?: string
    action?: BlockAction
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
                <EmptyTitle className="text-label font-medium">{title}</EmptyTitle>
                {description ? (
                    <EmptyDescription className="text-label">{description}</EmptyDescription>
                ) : null}
            </EmptyHeader>
            {action ? (
                <EmptyContent>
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
                </EmptyContent>
            ) : null}
        </Empty>
    )
}
