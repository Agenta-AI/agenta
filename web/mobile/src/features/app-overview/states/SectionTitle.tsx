import type {ReactNode} from "react"

export const SectionTitle = ({title, action}: {title: ReactNode; action?: ReactNode}) => (
    <div className="mb-3 flex min-w-0 items-center justify-between gap-2">
        <h2 className="m-0 min-w-0 truncate text-title text-foreground">{title}</h2>
        {action}
    </div>
)
