import type {ReactNode} from "react"

/** One titled group of the Export agent modal. */
export const AgentExportSection = ({
    title,
    caption,
    end,
    children,
}: {
    title: ReactNode
    caption?: ReactNode
    /** A control at the end of the title row, such as the selected size. */
    end?: ReactNode
    children: ReactNode
}) => (
    <section className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline justify-between gap-3">
                <h3 className="m-0 text-label font-medium text-foreground">{title}</h3>
                {end}
            </div>
            {caption ? <p className="m-0 text-meta text-muted-foreground">{caption}</p> : null}
        </div>
        {children}
    </section>
)
