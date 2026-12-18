import {useState, type Ref} from "react"

import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {CardRow, FileName, SimpleTooltip} from "@agenta/ui/composed"
import {Button, cn, SkeletonBlock} from "@agenta/ui/ui"
import {DownloadSimple, ImageSquare} from "@phosphor-icons/react"

import {useChatFileCards} from "./chatFileCards"

/** The picture's own size, once the browser has drawn it. */
interface Drawn {
    src: string
    width: number
    height: number
}

/**
 * A picture in an answer, at its own shape: at most 360px tall and never larger than its own size,
 * centred on muted. Download sits on it, top right. A picture that is lost is a row with Try again.
 */
export const ImageCard = ({
    ref,
    name,
    src,
    failed,
    onRetry,
    onExpand,
    onDownload,
    onError,
}: {
    ref?: Ref<HTMLElement>
    name: string
    /** Absent while the picture loads. */
    src?: string
    failed: boolean
    onRetry: () => void
    onExpand?: () => void
    onDownload?: () => void
    /** The browser could not draw `src`. */
    onError?: () => void
}) => {
    const t = useT(drivePreviewCatalog)
    const {image: card} = useChatFileCards()
    const [drawn, setDrawn] = useState<Drawn | null>(null)
    if (failed)
        return (
            <CardRow
                icon={<ImageSquare />}
                title={<FileName name={name} />}
                detail={t("entityUi.drivePreview.imageNotLoaded")}
                end={
                    <Button variant="ghost" size="sm" className="relative" onClick={onRetry}>
                        {t("entityUi.drivePreview.tryAgain")}
                    </Button>
                }
            />
        )
    const shown = src && drawn?.src === src ? drawn : null
    return (
        <figure ref={ref} className="group/inline-image relative m-0 min-w-0">
            {/* Until the picture is drawn its space keeps one shape, and only that space pulses. */}
            <button
                type="button"
                disabled={!onExpand}
                aria-label={t("entityUi.drivePreview.expandName", {name})}
                onClick={onExpand}
                style={
                    shown
                        ? {
                              aspectRatio: `${shown.width} / ${shown.height}`,
                              maxHeight: `min(360px, ${shown.height}px)`,
                          }
                        : undefined
                }
                className={cn(
                    "focus-ring-inset relative block w-full cursor-zoom-in overflow-hidden rounded-lg bg-muted p-0 disabled:cursor-default",
                    card ? "border border-solid border-border-muted" : "border-0",
                    !shown && "aspect-[8/5] max-h-90",
                )}
            >
                {shown ? null : <SkeletonBlock active className="absolute inset-0 rounded-none" />}
                {src ? (
                    // next/image cannot optimize a data, object or unknown remote URL.
                    <img
                        src={src}
                        alt={name}
                        draggable={false}
                        onLoad={(event) => {
                            const {naturalWidth: width, naturalHeight: height} = event.currentTarget
                            setDrawn(width && height ? {src, width, height} : null)
                        }}
                        onError={onError}
                        className={cn(
                            "absolute inset-0 size-full object-scale-down transition-opacity duration-[var(--duration-base)] motion-reduce:transition-none",
                            !shown && "opacity-0",
                        )}
                    />
                ) : null}
            </button>
            {card && onDownload ? (
                <span className="absolute top-2 right-2 opacity-0 transition-opacity duration-[var(--duration-fast)] group-focus-within/inline-image:opacity-100 group-hover/inline-image:opacity-100 [@media(hover:none)]:opacity-100">
                    <SimpleTooltip title={t("entityUi.drivePreview.download")}>
                        <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label={t("entityUi.drivePreview.downloadName", {name})}
                            onClick={onDownload}
                        >
                            <DownloadSimple size={14} />
                        </Button>
                    </SimpleTooltip>
                </span>
            ) : null}
        </figure>
    )
}
