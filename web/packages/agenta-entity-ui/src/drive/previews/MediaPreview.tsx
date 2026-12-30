import {type MediaHTMLAttributes, useState} from "react"

import {PlayIcon} from "@phosphor-icons/react"

import {useDriveMediaSrc} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"

import {NoPreview} from "./NoPreview"
import {isObjectUrl} from "./objectUrl"
import {PlayerBar} from "./PlayerBar"
import {PreviewLoadError} from "./PreviewLoadError"
import {BlockSkeleton} from "./PreviewSkeleton"
import {usePreviewChrome} from "./usePreviewChrome"
import {useRetryDriveFile} from "./useRetryDriveFile"

const finite = (seconds: number) => (Number.isFinite(seconds) ? seconds : null)

/** A sound or a video, 16px in from the edges, with one control bar. */
export const MediaPreview = ({file, kind}: {file: DriveOpenFile; kind: "audio" | "video"}) => {
    const {src, failed: unread, onError} = useDriveMediaSrc(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const [element, setElement] = useState<HTMLMediaElement | null>(null)
    const [readySrc, setReadySrc] = useState<string | null>(null)
    const [brokenSrc, setBrokenSrc] = useState<string | null>(null)
    const [playing, setPlaying] = useState(false)
    const [time, setTime] = useState(0)
    const [duration, setDuration] = useState<number | null>(null)
    usePreviewChrome({commentable: false})

    if (brokenSrc !== null && brokenSrc === src)
        return <NoPreview file={file} reason="unreadable" />
    if (retrying || unread) return <PreviewLoadError retry={retry} retrying={retrying} />

    const ready = src !== null && readySrc === src
    const toggle = () => {
        if (!element) return
        if (element.paused) void element.play().catch(() => setPlaying(false))
        else element.pause()
    }
    const player: MediaHTMLAttributes<HTMLMediaElement> = {
        preload: "metadata",
        src: src ?? undefined,
        onLoadedMetadata: (event) => {
            setReadySrc(src)
            setDuration(finite(event.currentTarget.duration))
        },
        onDurationChange: (event) => setDuration(finite(event.currentTarget.duration)),
        onTimeUpdate: (event) => setTime(event.currentTarget.currentTime),
        onPlay: () => setPlaying(true),
        onPause: () => setPlaying(false),
        onError: () => {
            if (src && isObjectUrl(src)) setBrokenSrc(src)
            else onError()
        },
    }
    return (
        <div
            aria-busy={!ready}
            className="relative flex min-h-0 flex-1 items-center justify-center bg-muted p-4"
        >
            {ready ? null : (
                <div className="absolute inset-4 flex items-center justify-center">
                    <BlockSkeleton shape={kind === "video" ? "page" : "bar"} />
                </div>
            )}
            <div
                className={`flex max-h-full w-full flex-col overflow-hidden rounded-sm bg-scrim ${
                    ready ? "" : "invisible"
                }`}
            >
                {kind === "video" ? (
                    <div className="relative flex min-h-0 shrink">
                        <video
                            {...player}
                            ref={setElement}
                            playsInline
                            onClick={toggle}
                            className="min-h-0 w-full object-contain"
                        />
                        {playing ? null : (
                            // The bar below has the same button for the keyboard.
                            <button
                                type="button"
                                tabIndex={-1}
                                aria-hidden
                                onClick={toggle}
                                className="absolute inset-0 flex cursor-pointer items-center justify-center border-0 bg-transparent p-0"
                            >
                                <span className="flex size-8 items-center justify-center rounded-round bg-scrim text-on-scrim">
                                    <PlayIcon size={16} />
                                </span>
                            </button>
                        )}
                    </div>
                ) : (
                    <audio {...player} ref={setElement} />
                )}
                <PlayerBar
                    playing={playing}
                    time={time}
                    duration={duration}
                    onToggle={toggle}
                    onSeek={(next) => {
                        if (!element) return
                        element.currentTime = next
                        setTime(next)
                    }}
                />
            </div>
        </div>
    )
}
