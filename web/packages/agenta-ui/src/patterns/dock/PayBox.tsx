import {Fragment, useState, type ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {CollapseCaret} from "../../primitives/collapse-caret"
import {HeightCollapse} from "../../primitives/height-collapse"

export interface PayBoxDetail {
    label: ReactNode
    value: ReactNode
}

export interface PayBoxProps {
    /** The field the text is, in a meta line ("Message", "What it sends"). */
    label: ReactNode
    /** What the call sends; cut at 2 lines until the box opens. */
    text: ReactNode
    /** Label and value lines the open box shows under a divider. */
    details?: PayBoxDetail[]
    /** The whole box opens and closes on a press: a caret, an accent hover, aria-expanded. */
    opens?: boolean
    className?: string
    [data: `data-${string}`]: string | boolean | undefined
}

/**
 * The gray box of what a call sends: a meta label, the text cut at 2 lines, and, when it opens,
 * the whole text and compact label and value lines.
 */
export const PayBox = ({
    label,
    text,
    details = [],
    opens = false,
    className,
    ...data
}: PayBoxProps) => {
    const [open, setOpen] = useState(false)
    const shown = opens && open
    const Tag = opens ? "button" : "div"
    return (
        <Tag
            type={opens ? "button" : undefined}
            aria-expanded={opens ? shown : undefined}
            onClick={opens ? () => setOpen((value) => !value) : undefined}
            {...data}
            className={cn(
                "box-border flex w-full flex-col gap-0.5 rounded-md border-0 bg-secondary px-3 py-2 text-left font-[inherit] text-foreground",
                opens &&
                    "cursor-pointer transition-colors duration-fast ease-out hover:bg-accent focus-ring motion-reduce:transition-none",
                className,
            )}
        >
            <span className="flex items-center justify-between text-meta text-muted-foreground">
                {label}
                {opens ? (
                    <CollapseCaret
                        open={shown}
                        className="in-data-[phone-scale]:[translate:0_0.85px]"
                    />
                ) : null}
            </span>
            <span
                className={cn(
                    "block whitespace-pre-wrap break-words text-body-sm text-foreground in-data-[phone-scale]:text-body in-data-[phone-scale]:leading-5.5",
                    !shown && "line-clamp-2",
                )}
            >
                {text}
            </span>
            {opens && details.length > 0 ? (
                <HeightCollapse open={shown} fade>
                    <span className="mt-2 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1 border-0 border-t border-solid border-border-muted pt-2 text-body-sm">
                        {details.map((detail, index) => (
                            <Fragment key={index}>
                                <span className="text-muted-foreground">{detail.label}</span>
                                <span className="whitespace-pre-wrap break-words text-foreground">
                                    {detail.value}
                                </span>
                            </Fragment>
                        ))}
                    </span>
                </HeightCollapse>
            ) : null}
        </Tag>
    )
}
