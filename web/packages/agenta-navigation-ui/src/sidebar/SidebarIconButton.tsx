import type {ComponentProps} from "react"

import {SimpleTooltip} from "@agenta/ui/composed"
import {Button, cn} from "@agenta/ui/ui"

import {useSidebarView} from "./view"

/** A 24px icon button of the sidebar. Its label is its tooltip; a finger gets no tooltip. */
export const SidebarIconButton = ({
    label,
    tooltip = true,
    side = "top",
    align,
    sideOffset,
    className,
    children,
    ...props
}: Omit<ComponentProps<typeof Button>, "size" | "variant" | "aria-label"> & {
    label: string
    /** Off for the buttons of a group heading: they show on hover already. */
    tooltip?: boolean
} & Pick<ComponentProps<typeof SimpleTooltip>, "side" | "align" | "sideOffset">) => {
    const {surface} = useSidebarView()
    return (
        <SimpleTooltip
            title={tooltip && surface !== "phone" ? label : undefined}
            side={side}
            align={align}
            sideOffset={sideOffset}
        >
            {/* The span takes the tooltip: a menu trigger can then sit on the button itself. */}
            <span className="inline-flex">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    {...props}
                    aria-label={label}
                    className={cn(
                        "ag-sb-tap shrink-0 text-muted-foreground hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary data-[state=open]:text-foreground",
                        className,
                    )}
                >
                    {children}
                </Button>
            </span>
        </SimpleTooltip>
    )
}
