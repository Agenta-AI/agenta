import {useLayoutEffect, useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import type {PaneAction} from "@agenta/ui/pane"
import {MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon} from "@phosphor-icons/react"

import {useDriveMediaSrc} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"

import {NoPreview} from "./NoPreview"
import {isObjectUrl} from "./objectUrl"
import {PreviewLoadError} from "./PreviewLoadError"
import {BlockSkeleton} from "./PreviewSkeleton"
import {usePreviewChrome} from "./usePreviewChrome"
import {useRetryDriveFile} from "./useRetryDriveFile"
import {useUnfocusedKeys} from "./useUnfocusedKeys"

const NO_ACTIONS: readonly PaneAction[] = []

/** An image that fits the pane; zoomed, it has its full size and scrolls both ways. */
export const ImagePreview = ({file}: {file: DriveOpenFile}) => {
    const t = useT(drivePreviewCatalog)
    const media = useDriveMediaSrc(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
    const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
    const [zoomed, setZoomed] = useState(false)
    const stageRef = useRef<HTMLDivElement>(null)

    const broken = brokenSrc !== null && brokenSrc === media.src
    const failed = !broken && (retrying || media.failed)
    const drawn = !broken && !failed
    const loaded = media.src !== null && loadedSrc === media.src

    const label = zoomed
        ? t("entityUi.drivePreview.zoomOut")
        : t("entityUi.drivePreview.zoomIn")
    const actions = useMemo<readonly PaneAction[]>(
        () => [
            {
                key: "zoom",
                label,
                icon: zoomed ? <MagnifyingGlassMinusIcon /> : <MagnifyingGlassPlusIcon />,
                display: "icon",
                onSelect: () => setZoomed((on) => !on),
            },
        ],
        [label, zoomed],
    )
    usePreviewChrome({commentable: false, actions: drawn ? actions : NO_ACTIONS})
    useUnfocusedKeys((key) => {
        if (key !== "Enter" || !loaded) return false
        setZoomed((on) => !on)
        return true
    })

    // The middle of the image first, so every cut edge shows that there is more.
    useLayoutEffect(() => {
        const stage = stageRef.current
        if (!zoomed || !stage) return
        stage.scrollTo({
            left: (stage.scrollWidth - stage.clientWidth) / 2,
            top: (stage.scrollHeight - stage.clientHeight) / 2,
        })
    }, [zoomed])

    if (broken) return <NoPreview file={file} reason="unreadable" />
    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    return (
        <div
            ref={stageRef}
            aria-busy={!loaded}
            className={`relative min-h-0 flex-1 ${
                zoomed ? "overflow-auto bg-logo-ground" : "overflow-hidden bg-muted"
            }`}
        >
            {loaded ? null : (
                <div className="absolute inset-4 flex items-center justify-center">
                    <BlockSkeleton shape="page" />
                </div>
            )}
            {media.src ? (
                <button
                    type="button"
                    aria-label={label}
                    onClick={() => setZoomed((on) => !on)}
                    className={`border-0 bg-transparent p-0 focus-ring ${loaded ? "" : "invisible"} ${
                        zoomed
                            ? "flex min-h-full w-max min-w-full cursor-zoom-out items-center justify-center"
                            : "absolute inset-4 flex cursor-zoom-in items-center justify-center"
                    }`}
                >
                    {/* An authenticated or object URL; next/image can optimize neither. */}
                    <img
                        src={media.src}
                        alt={file.path.split("/").pop() ?? file.path}
                        onLoad={() => setLoadedSrc(media.src)}
                        onError={() => {
                            if (media.src && isObjectUrl(media.src)) setBrokenSrc(media.src)
                            else media.onError()
                        }}
                        className={
                            zoomed
                                ? "max-w-none shrink-0"
                                : "max-h-full max-w-full shrink-0 rounded-sm bg-logo-ground object-contain shadow-[0_0_0_1px_var(--border-muted)]"
                        }
                    />
                </button>
            ) : null}
        </div>
    )
}
