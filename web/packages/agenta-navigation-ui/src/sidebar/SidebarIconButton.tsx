import type {ComponentProps} from "react"

import {SimpleTooltip} from "@agenta/ui/composed"
import {Button, cn} from "@agenta/ui/ui"

import {useSidebarView} from "./view"

/** A 24px icon button of the sidebar. Its label is its tooltip; a finger gets no tooltip. */
export const SidebarIconButton = ({
    label,
    side = "top",
    className,
    children,
    ...props
}: Omit<ComponentProps<typeof Button>, "size" | "variant" | "aria-label"> & {
    label: string
    side?: ComponentProps<typeof SimpleTooltip>["side"]
}) => {
    const {surface} = useSidebarView()
    return (
        <SimpleTooltip title={surface === "phone" ? undefined : label} side={side}>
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
