import type {ComponentProps, KeyboardEvent} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {clampSidebarWidth, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH} from "@agenta/navigation"
import {ResizeEdgeLine} from "@agenta/ui/ui"

const KEY_STEP_PX = 10

/** The edge between the sidebar and the page: drag it, or move it with the arrow keys. */
export const ResizeEdge = ({
    width,
    onWidth,
    collapsed,
    ...drag
}: {
    width: number
    onWidth: (width: number) => void
    collapsed: boolean
} & ComponentProps<"div">) => {
    const t = useT(sidebarCatalog)
    const onKeyDown = (event: KeyboardEvent) => {
        const next = {
            ArrowLeft: width - KEY_STEP_PX,
            ArrowRight: width + KEY_STEP_PX,
            Home: SIDEBAR_MIN_WIDTH,
            End: SIDEBAR_MAX_WIDTH,
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        onWidth(clampSidebarWidth(next))
    }
    return (
        <div
            {...drag}
            role="separator"
            aria-orientation="vertical"
            aria-label={t("sidebar.resize")}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={width}
            tabIndex={collapsed ? -1 : 0}
            onKeyDown={onKeyDown}
            className="group absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none focus-ring"
        >
            <ResizeEdgeLine className="group-data-[resizing=true]/rail:bg-border-strong" />
        </div>
    )
}
