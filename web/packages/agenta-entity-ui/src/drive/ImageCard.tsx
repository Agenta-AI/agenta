import {useState, type Ref} from "react"

import {fileTypeChip} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {CardRow, FileName, SimpleTooltip} from "@agenta/ui/composed"
import {Button, cn, SkeletonBlock} from "@agenta/ui/ui"
import {DownloadSimple, ImageSquare} from "@phosphor-icons/react"

import {useChatFileCards} from "./chatFileCards"

/** A picture in an answer: its preview, name and Download; a row with Try again when it is lost. */
export const ImageCard = ({
    ref,
    name,
    src,
    size,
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
    size?: string
    failed: boolean
    onRetry: () => void
    onExpand?: () => void
    onDownload?: () => void
    /** The browser could not draw `src`. */
    onError?: () => void
}) => {
    const t = useT(drivePreviewCatalog)
    const {image: card} = useChatFileCards()
    const [shown, setShown] = useState<string | null>(null)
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
    return (
        <figure
            ref={ref}
            className={cn(
                "group/inline-image m-0 min-w-0 overflow-hidden rounded-lg",
                card && "border border-solid border-border bg-card",
            )}
        >
            {/* One box from the first frame, so the words under it never move. */}
            <button
                type="button"
                disabled={!onExpand}
                aria-label={t("entityUi.drivePreview.expandName", {name})}
                onClick={onExpand}
                className="focus-ring-inset relative block aspect-[8/5] max-h-[360px] w-full cursor-zoom-in border-0 bg-muted p-0 disabled:cursor-default"
            >
                {src && shown === src ? null : (
                    <SkeletonBlock active className="absolute inset-0 rounded-none" />
                )}
                {src ? (
                    // next/image cannot optimize a data, object or unknown remote URL.
                    <img
                        src={src}
                        alt={name}
                        draggable={false}
                        onLoad={() => setShown(src)}
                        onError={onError}
                        className={cn(
                            "absolute inset-0 size-full object-scale-down transition-opacity duration-[var(--duration-base)] motion-reduce:transition-none",
                            shown !== src && "opacity-0",
                        )}
                    />
                ) : null}
            </button>
            {card ? (
                <figcaption className="flex h-12 items-center gap-3 border-0 border-t border-solid border-border-muted pl-3 pr-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                        <FileName name={name} className="text-label text-foreground" />
                        <span className="flex gap-2 text-meta text-muted-foreground">
                            <span>{fileTypeChip(name)}</span>
                            {size ? <span>{size}</span> : null}
                        </span>
                    </span>
                    {onDownload ? (
                        <SimpleTooltip title={t("entityUi.drivePreview.download")}>
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t("entityUi.drivePreview.downloadName", {name})}
                                onClick={onDownload}
                                className="text-muted-foreground opacity-0 transition-opacity duration-[var(--duration-fast)] focus-visible:opacity-100 group-focus-within/inline-image:opacity-100 group-hover/inline-image:opacity-100 [@media(hover:none)]:opacity-100"
                            >
                                <DownloadSimple size={14} />
                            </Button>
                        </SimpleTooltip>
                    ) : null}
                </figcaption>
            ) : null}
        </figure>
    )
}
