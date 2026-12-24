import type {ReactNode} from "react"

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
}

export interface EmptyBlockProps {
    icon: ReactNode
    title: string
    description?: string
    action?: BlockAction
}

/** An empty view: a 40px Mark, a title, one line and at most one button. */
export function EmptyBlock({icon, title, description, action}: EmptyBlockProps) {
    return (
        <Empty className="gap-3 py-10">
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
                        variant="outline"
                        size="sm"
                        loading={action.busy}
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
