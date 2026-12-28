import type {ReactNode} from "react"

/** A part that comes when the run ends. In a watched turn its height and its gap open from zero. */
export const TurnEnd = ({children}: {children: ReactNode}) => (
    <div className="ag-turn-end flex min-w-0 flex-col gap-2 empty:hidden">{children}</div>
)
