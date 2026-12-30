import type {ComponentProps, ReactNode} from "react"

import {cn} from "@agenta/ui/ui"
import {CaretUpDownIcon} from "@phosphor-icons/react"

/** The name of the project, agent or page set you are in; a press opens the others. */
export const TriggerRow = ({
    icon,
    name,
    arrow,
    className,
    ...props
}: {
    icon: ReactNode
    name: string
    /** The arrow shows on hover and touch, or always. */
    arrow: "hover" | "always"
} & Omit<ComponentProps<"button">, "children">) => (
    <button
        type="button"
        {...props}
        className={cn(
            // A title row is as high as the pages under it, and stronger; a trigger in a bar keeps its height.
            arrow === "always" ? "h-[var(--sb-row)] font-medium" : "ag-sb-tap h-7",
            "ag-sb-trigger flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-body text-foreground transition-colors [font-family:inherit] hover:bg-accent data-[state=open]:bg-accent focus-ring [&>svg:first-child]:shrink-0 [&>svg:first-child]:text-muted-foreground [&:is(:hover,[data-state=open])>svg:first-child]:text-foreground",
            className,
        )}
    >
        {icon}
        <span className="min-w-0 truncate">{name}</span>
        <CaretUpDownIcon
            aria-hidden
            size={14}
            className="ag-sb-updown"
            data-always={arrow === "always" || undefined}
        />
    </button>
)
