import type {ReactNode} from "react"

/** A compact transcript row for a client tool; without an icon (`bare`) it takes the host's row type. */
export const ChipRow = ({icon, children}: {icon: ReactNode; children: ReactNode}) => (
    <div
        className={`flex min-w-0 items-center gap-2 ${icon ? "py-1" : "py-0.5 [&_.text-meta]:text-label"}`}
    >
        {icon ? <span className="shrink-0">{icon}</span> : null}
        {children}
    </div>
)
