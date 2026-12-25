import type {ReactNode} from "react"

export const QueueConfigField = ({label, children}: {label: string; children: ReactNode}) => (
    <div className="flex flex-col gap-1.5">
        <span className="text-label text-foreground">{label}</span>
        <div className="min-w-0 text-body text-foreground">{children}</div>
    </div>
)
