import type {ReactNode} from "react"

/** One titled list of the pane's home; two-line rows sit 8px apart (ROW-04). */
export const HomeSection = ({title, children}: {title: string; children: ReactNode}) => (
    <section aria-label={title} className="flex flex-col gap-2">
        <h3 className="m-0 px-2 text-meta font-normal text-muted-foreground">{title}</h3>
        {children}
    </section>
)
