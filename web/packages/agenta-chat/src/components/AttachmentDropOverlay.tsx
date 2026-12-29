import {useT} from "@agenta/i18n"
import chatAttachmentDropOverlayCatalog from "@agenta/i18n/catalogs/chat.attachmentDropOverlay"
import {UploadSimple} from "@phosphor-icons/react"

export interface AttachmentDropOverlayProps {
    /** A drag carrying files is over the target. */
    active: boolean
    /** The tray is full, so this drop would be rejected wholesale. */
    atMax?: boolean
    /** What the tray accepts, shown as the secondary line. */
    hint?: string
    className?: string
}

/**
 * The "drop files here" state for whatever owns the drop target. At the limit it says so rather
 * than inviting a drop it is about to reject.
 */
export const AttachmentDropOverlay = ({
    active,
    atMax = false,
    hint,
    className,
}: AttachmentDropOverlayProps) => {
    const t = useT(chatAttachmentDropOverlayCatalog)
    if (!active) return null
    return (
        // A neutral layer with a dashed outline inset 5px; at the limit the title is muted, not red.
        <div
            className={`ag-drop pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-0.5 rounded-[inherit] bg-background outline-dashed outline-[1.5px] -outline-offset-[5px] outline-foreground/40 ${className ?? ""}`}
        >
            <span
                className={`flex items-center gap-1.5 text-label font-medium ${atMax ? "text-muted-foreground" : "text-foreground"}`}
            >
                <UploadSimple size={14} aria-hidden />
                {atMax
                    ? t("chat.attachmentDropOverlay.limitReached")
                    : t("chat.attachmentDropOverlay.dropToAttach")}
            </span>
            {hint && <span className="text-meta text-muted-foreground">{hint}</span>}
        </div>
    )
}

export default AttachmentDropOverlay
