import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {PauseIcon, PlayIcon} from "@phosphor-icons/react"

const two = (n: number) => String(n).padStart(2, "0")

/** "1:12", "1:02:07". */
const clock = (seconds: number): string => {
    const whole = Math.floor(seconds)
    const hours = Math.floor(whole / 3600)
    const minutes = Math.floor((whole % 3600) / 60)
    const rest = two(whole % 60)
    return hours ? `${hours}:${two(minutes)}:${rest}` : `${minutes}:${rest}`
}

export interface PlayerBarProps {
    playing: boolean
    time: number
    /** Null while unknown, or for a stream with no end. */
    duration: number | null
    onToggle: () => void
    onSeek: (time: number) => void
}

/** Play, the timeline and the time, under a video or alone for a sound. */
export const PlayerBar = ({playing, time, duration, onToggle, onSeek}: PlayerBarProps) => {
    const t = useT(drivePreviewCatalog)
    const text = duration === null ? clock(time) : `${clock(time)} / ${clock(duration)}`
    const share = duration ? Math.min(100, (time / duration) * 100) : 0
    return (
        <div className="flex h-8 w-full shrink-0 items-center gap-2 px-3 text-caption font-normal tabular-nums text-on-scrim">
            <button
                type="button"
                aria-label={
                    playing ? t("entityUi.drivePreview.pause") : t("entityUi.drivePreview.play")
                }
                onClick={onToggle}
                className="relative flex shrink-0 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-current focus-ring after:absolute after:-inset-2 after:content-['']"
            >
                {playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
            </button>
            <span className="relative h-1 min-w-0 flex-1 rounded-xs bg-on-scrim/25 has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-solid has-focus-visible:outline-on-scrim">
                <span
                    className="absolute inset-y-0 left-0 rounded-xs bg-on-scrim"
                    style={{width: `${share}%`}}
                />
                <input
                    type="range"
                    aria-label={t("entityUi.drivePreview.seek")}
                    aria-valuetext={text}
                    min={0}
                    max={duration ?? 0}
                    step={1}
                    value={time}
                    disabled={duration === null}
                    onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
                    className="absolute inset-x-0 -inset-y-2.5 m-0 h-6 w-full cursor-pointer opacity-0"
                />
            </span>
            <span className="shrink-0">{text}</span>
        </div>
    )
}
