import {useEffect, useRef} from "react"

import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {FileIcon} from "@phosphor-icons/react"

/** The drop lands in the open folder: a line around the entries. */
export const DropFrame = () => (
    <span
        aria-hidden
        className="ag-drop pointer-events-none absolute inset-2 rounded-md bg-accent/60 shadow-[inset_0_0_0_1px_var(--border-strong)]"
    />
)

/** "2 files" beside the pointer while a drag is over the explorer. */
export function DropChip({count}: {count: number}) {
    const t = useT(driveBrowserCatalog)
    const chip = useRef<HTMLSpanElement>(null)
    useEffect(() => {
        const follow = (event: DragEvent) => {
            if (!chip.current) return
            chip.current.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 12}px)`
            chip.current.style.opacity = "1"
        }
        window.addEventListener("dragover", follow)
        return () => window.removeEventListener("dragover", follow)
    }, [])
    return (
        <span
            ref={chip}
            role="status"
            className="pointer-events-none fixed left-0 top-0 z-50 flex items-center gap-1.5 rounded-md border border-solid border-border bg-popover px-2 py-1 text-meta text-popover-foreground opacity-0 shadow-overlay"
        >
            <FileIcon aria-hidden className="size-3.5" />
            {t("entityUi.driveBrowser.files", {count})}
        </span>
    )
}
