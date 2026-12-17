import {useEffect, useRef, useState, type ReactElement, type RefObject} from "react"

import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {isOverlayOpen} from "@agenta/shared/utils"
import {
    Button,
    cn,
    Kbd,
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@agenta/ui/ui"
import {Check, X} from "@phosphor-icons/react"

const BARS = 28
/** How often the wave takes a new level. */
const STEP_MS = 70
/** Speech rarely fills the analyser: lift it into a readable range. */
const GAIN = 2.2

/** Dictation takes over the bar: a red dot, the time, the mic level, Cancel and Done. */
export function ComposerRecorder({
    startedAt,
    analyserRef,
    compact,
    keyTips,
    small = false,
    onCancel,
    onDone,
}: {
    startedAt: number | null
    analyserRef?: RefObject<AnalyserNode | null>
    /** A phone: an 84px wave. */
    compact: boolean
    /** Name the keys in tooltips (not on touch). */
    keyTips: boolean
    /** The 24px size of a small box. */
    small?: boolean
    onCancel: () => void
    onDone: () => void
}) {
    const t = useT(chatChatComposerCatalog)
    // A live region announces a change, so its text arrives after it mounts.
    const rootRef = useRef<HTMLSpanElement>(null)
    const [announced, setAnnounced] = useState(false)
    useEffect(() => setAnnounced(true), [])

    // The field is locked while speech comes in, so the keys are the recorder's.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.isComposing || isOverlayOpen(rootRef.current)) return
            if (event.key === "Escape") {
                event.preventDefault()
                onCancel()
            } else if (event.key === "Enter") {
                // A focused button (Cancel, Done) acts on its own Enter.
                if ((event.target as HTMLElement | null)?.closest?.("button")) return
                event.preventDefault()
                onDone()
            }
        }
        // Window, before the sheet this may sit in: its Escape would close the note.
        window.addEventListener("keydown", onKey, true)
        return () => window.removeEventListener("keydown", onKey, true)
    }, [onCancel, onDone])

    const cancel = (
        <Button
            variant="ghost"
            size={small ? "icon-xs" : "icon-sm"}
            onClick={onCancel}
            aria-label={t("chat.chatComposer.cancel")}
            className="rounded-md text-muted-foreground"
        >
            <X className={small ? "size-3.5" : "size-4"} />
        </Button>
    )
    // Drawn as Send: Done is the primary action while recording.
    const done = (
        <Button
            size={small ? "icon-xs" : "icon-sm"}
            onClick={onDone}
            aria-label={t("chat.chatComposer.done")}
            className="rounded-md"
        >
            <Check className={small ? "size-3.5" : "size-4"} />
        </Button>
    )

    return (
        <>
            <span role="status" aria-live="polite" className="sr-only">
                {announced ? t("chat.chatComposer.recording") : null}
            </span>
            {/* The timer and wave sit with the buttons, on the right; the bars show the mic is live. */}
            <span ref={rootRef} className="ml-auto flex min-w-0 items-center gap-2">
                <Elapsed startedAt={startedAt} />
                <Wave analyserRef={analyserRef} compact={compact} />
                <KeyTip enabled={keyTips} label={t("chat.chatComposer.cancel")} keys="esc">
                    {cancel}
                </KeyTip>
                <KeyTip enabled={keyTips} label={t("chat.chatComposer.done")} keys="↵">
                    {done}
                </KeyTip>
            </span>
        </>
    )
}

function KeyTip({
    enabled,
    label,
    keys,
    children,
}: {
    enabled: boolean
    label: string
    keys: string
    children: ReactElement
}) {
    if (!enabled) return children
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>{children}</TooltipTrigger>
                <TooltipContent>
                    <span className="flex items-center gap-1.5">
                        {label}
                        <Kbd>{keys}</Kbd>
                    </span>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}

/** m:ss since the recording started; not announced. */
function Elapsed({startedAt}: {startedAt: number | null}) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const id = window.setInterval(() => setNow(Date.now()), 250)
        return () => window.clearInterval(id)
    }, [])
    const seconds = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0
    return (
        <span aria-hidden className="w-7.5 shrink-0 text-meta tabular-nums text-muted-foreground">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </span>
    )
}

/** 28 bars from the mic level, newest on the right. Drawn from the frame loop, not from React state. */
function Wave({
    analyserRef,
    compact,
}: {
    analyserRef?: RefObject<AnalyserNode | null>
    compact: boolean
}) {
    const barsRef = useRef<HTMLSpanElement | null>(null)
    // The staggered loop runs until the first level frame lands, then the bars follow the mic.
    const [live, setLive] = useState(false)

    useEffect(() => {
        const root = barsRef.current
        if (!root || !analyserRef) return
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
        const bars = Array.from(root.children) as HTMLElement[]
        const levels = new Array<number>(BARS).fill(0)
        let spectrum: Uint8Array<ArrayBuffer> | null = null
        let last = 0
        let raf = 0
        const draw = (time: number) => {
            const analyser = analyserRef.current
            if (analyser && time - last >= STEP_MS) {
                if (!last) setLive(true)
                last = time
                if (!spectrum || spectrum.length !== analyser.frequencyBinCount) {
                    spectrum = new Uint8Array(analyser.frequencyBinCount)
                }
                analyser.getByteFrequencyData(spectrum)
                // The low half holds the voice; the rest is mostly hiss.
                const bins = Math.max(1, Math.floor(spectrum.length * 0.55))
                let sum = 0
                for (let i = 0; i < bins; i++) sum += spectrum[i]
                levels.push(Math.min(1, (sum / bins / 255) * GAIN))
                levels.shift()
                bars.forEach((bar, i) => {
                    bar.style.transform = `scaleY(${Math.max(0.12, levels[i])})`
                })
            }
            raf = requestAnimationFrame(draw)
        }
        raf = requestAnimationFrame(draw)
        return () => cancelAnimationFrame(raf)
    }, [analyserRef])

    return (
        <span
            ref={barsRef}
            aria-hidden
            className={cn(
                "flex h-6 shrink-0 items-center gap-0.5 overflow-hidden",
                compact ? "w-21" : "w-33",
            )}
        >
            {Array.from({length: BARS}, (_, i) => (
                <i
                    key={i}
                    className={cn(
                        "block h-full w-0.5 shrink-0 origin-center scale-y-[0.12] rounded-[1px] bg-foreground/55",
                        !live && "ag-level",
                    )}
                    style={live ? undefined : {animationDelay: `${(i % 7) * -170}ms`}}
                />
            ))}
        </span>
    )
}
