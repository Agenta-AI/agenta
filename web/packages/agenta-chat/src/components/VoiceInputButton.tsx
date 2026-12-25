import {useCallback, useEffect, useRef, useState, type RefObject} from "react"

import type {ComposerSurface, RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import chatVoiceInputButtonCatalog from "@agenta/i18n/catalogs/chat.voiceInputButton"
import {dictationLanguageAtom} from "@agenta/shared/state"
import {pushToTalkLabel} from "@agenta/shared/utils"
import {SimpleTooltip} from "@agenta/ui/composed"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {CaretDown, Microphone, Stop, Waveform} from "@phosphor-icons/react"
import {useAtom, useAtomValue} from "jotai"
import {atomWithStorage} from "jotai/utils"

import {useHardwareKeyboard} from "../hooks/useHardwareKeyboard"
import {usePushToTalk} from "../hooks/usePushToTalk"
import {useVoiceInput} from "../hooks/useVoiceInput"

/**
 * Voice control for the composer, two modes (the last choice sticks):
 *  - "transcribe" — dictate speech to text, streamed live into the editor (Web Speech API).
 *  - "audio" — record a voice message; the parent owns the recorder and renders the recording
 *    takeover, so here the mic only starts it (`onStartAudio`).
 * Renders nothing where neither engine is supported; offers only the supported modes.
 */

type VoiceMode = "transcribe" | "audio"

/**
 * Voice messages are hidden from the UI until the agent service accepts audio attachments (D14).
 * The recorder, the recording takeover and the send-vs-attach path all stay wired — flip this to
 * bring the mode back. With it off there is one mode left, so the picker collapses to a bare mic.
 */
const VOICE_MESSAGE_MODE_ENABLED = false

/** `null` = the person has not picked a mode, so capability decides which one leads. An explicit
 * choice always wins and is never overridden. */
const voiceModeAtom = atomWithStorage<VoiceMode | null>("agenta:agent-chat:voice-mode.v2", null)

/** Each mode carries its own icon, so the button shows which is active and switching visibly
 * changes the control. Both stay voice-y — the difference is what comes OUT: a waveform for an
 * audio clip, and the microphone every phone keyboard uses for dictation. */
const modeIcon = (mode: VoiceMode, filled = false) =>
    mode === "audio" ? (
        <Waveform size={16} weight={filled ? "fill" : undefined} />
    ) : (
        <Microphone size={16} weight={filled ? "fill" : undefined} />
    )

const VoiceInputButton = ({
    inputRef,
    onStartAudio,
    audioSupported,
    audioPending,
    audioPerceivable,
    attachmentsFull,
    onDictationError,
    onDictatingChange,
    stopRef,
    disabled,
    surface = "default",
}: {
    inputRef: RefObject<RichChatInputHandle | null>
    onStartAudio: () => void
    audioSupported: boolean
    /** Report dictation failures upward so they surface in the shared mic notice rather than a
     * tooltip nobody hovers. The transcript itself stays local — it changes far too often to lift. */
    onDictationError: (message: string | null) => void
    /** Dictation locks the editor while it runs, which the composer owns. */
    onDictatingChange: (active: boolean) => void
    /** Where the composer picks up the stopper, so a send can close the mic it opened. */
    stopRef?: RefObject<() => void>
    /** Tray is at its file limit. A voice message attaches like any file, so recording one now
     * would be rejected on attach — i.e. the take would be destroyed after the fact. */
    attachmentsFull: boolean
    /** Awaiting the browser's mic prompt — shown here rather than as a composer takeover, since
     * the prompt is the browser's own UI and a page cannot dismiss it. */
    audioPending: boolean
    /** Whether the model can take audio in; `null` when the catalog does not say. Decides which
     * mode leads and explains itself in the menu — it never blocks recording (D6). */
    audioPerceivable: boolean | null
    disabled?: boolean
    /** The composer's look: `canvas` draws the mic like the paperclip, a 28 px kit button. */
    surface?: ComposerSurface
}) => {
    const t = useT(chatVoiceInputButtonCatalog)
    const modeLabel = (mode: VoiceMode) =>
        mode === "audio"
            ? t("chat.voiceInputButton.modeAudio")
            : t("chat.voiceInputButton.modeTranscribe")
    /** Verbs, so the tooltip says what pressing it will do — not just which mode is selected. */
    const modeHint = (mode: VoiceMode) =>
        mode === "audio"
            ? t("chat.voiceInputButton.hintAudio")
            : t("chat.voiceInputButton.hintTranscribe")
    const [chosenMode, setMode] = useAtom(voiceModeAtom)
    // Dictation produces text, so it works against any model; a voice message needs one that can
    // hear. With no explicit choice, lead with whichever the model can actually use.
    const mode: VoiceMode = chosenMode ?? (audioPerceivable === false ? "transcribe" : "audio")
    const transcribe = useVoiceInput(useAtomValue(dictationLanguageAtom))
    const hasKeyboard = useHardwareKeyboard()
    if (stopRef) stopRef.current = transcribe.stop

    useEffect(() => {
        onDictationError(transcribe.error)
    }, [transcribe.error, onDictationError])

    // Push the transcript through the editor's dictation session: committed words land as normal
    // text, the provisional tail is styled as unsettled. No document rewrite, so the undo history
    // and anything already typed survive.
    //
    // Unguarded: the browser can deliver a last final result in the same commit that ends the
    // session, and skipping the write there would drop exactly the words `active` exists to save.
    // Writing once the session is over is already a no-op — `endDictation` clears its ref.
    useEffect(() => {
        inputRef.current?.updateDictation(transcribe.finalText, transcribe.interimText)
    }, [transcribe.active, transcribe.finalText, transcribe.interimText, inputRef])

    // Settle the editor session once the recogniser actually stops (it emits a last final result
    // on the way out, so ending earlier would drop those words).
    const wasActive = useRef(false)
    useEffect(() => {
        if (wasActive.current && !transcribe.active) {
            inputRef.current?.endDictation()
            inputRef.current?.focus()
        }
        wasActive.current = transcribe.active
    }, [transcribe.active, inputRef])

    // Intent, not `active`: the browser's teardown takes seconds, and the editor must not stay
    // locked across it once the person has released the chord to type or send.
    useEffect(() => {
        onDictatingChange(transcribe.recording)
    }, [transcribe.recording, onDictatingChange])

    // Primary action first: a voice message is the default; dictation is the alternative.
    const modes: {key: VoiceMode; supported: boolean}[] = [
        {key: "audio", supported: VOICE_MESSAGE_MODE_ENABLED && audioSupported},
        {key: "transcribe", supported: transcribe.supported},
    ]
    const available = modes.filter((m) => m.supported)
    // A mode the person picked before it was withdrawn falls back to the first available one.
    const effective: VoiceMode | null =
        (available.find((m) => m.key === mode) ?? available[0])?.key ?? null

    // The mic only reflects a recording state for transcribe; audio recording is the parent's
    // takeover bar (which covers this button while active).
    const dictating = effective === "transcribe" && transcribe.recording

    // The editor session follows whether `start` actually opened one — rendered state lags a press
    // by a commit, and opening a second session over a running recogniser replays its whole
    // transcript into the new node. A press while the LAST session is merely closing does open one:
    // `beginDictation` settles the outgoing nodes rather than orphaning them, and the recogniser
    // queues the start across that teardown.
    const startDictation = useCallback(() => {
        if (transcribe.start()) inputRef.current?.beginDictation()
    }, [transcribe.start, inputRef])

    // Resolved after mount so SSR can't mismatch the glyph.
    const [holdLabel, setHoldLabel] = useState("Ctrl+Alt")
    useEffect(() => setHoldLabel(pushToTalkLabel()), [])

    // Hold ⌃⌥ / Ctrl+Alt to dictate. Same start/stop the button's own click drives.
    const rootRef = useRef<HTMLDivElement>(null)
    usePushToTalk({
        enabled: effective === "transcribe" && !disabled && !audioPending,
        rootRef,
        onStart: startDictation,
        onStop: transcribe.stop,
    })

    if (!effective) return null

    const toggle = () => {
        if (effective === "audio") {
            onStartAudio()
            return
        }
        if (transcribe.recording) transcribe.stop()
        else startDictation()
    }

    // A voice message on a model that can't take audio still records and attaches (the agent can
    // use the file with its tools) — it just won't be heard. Say so where the mode is chosen,
    // rather than blocking it (D6).
    const audioNotHeard = audioPerceivable === false

    // Icons in the menu too, so the mapping between a mode and the button's icon is taught here.
    const menuItems = available.map((m) => ({
        key: m.key,
        icon: modeIcon(m.key),
        label:
            m.key === "audio" && audioNotHeard ? (
                <span className="flex flex-col">
                    <span>{modeLabel(m.key)}</span>
                    <span className="text-meta text-muted-foreground">
                        {t("chat.voiceInputButton.cannotListen")}
                    </span>
                </span>
            ) : (
                modeLabel(m.key)
            ),
    }))

    // Dictation writes into the editor, so it is unaffected by the attachment limit.
    const audioBlocked = effective === "audio" && attachmentsFull

    const title = audioPending
        ? t("chat.voiceInputButton.waitingPrompt")
        : audioBlocked
          ? t("chat.voiceInputButton.limitReached")
          : dictating
            ? t("chat.voiceInputButton.stopDictation")
            : effective === "transcribe"
              ? hasKeyboard
                  ? t("chat.voiceInputButton.holdToDictate", {key: holdLabel})
                  : t("chat.voiceInputButton.hintTranscribe")
              : null

    const highlighted = dictating || audioPending

    return (
        <div ref={rootRef} className="flex items-center">
            <SimpleTooltip title={title}>
                {/* While dictating it stops: a red Stop square, never mistaken for Send (ACT-03). */}
                <Button
                    variant={dictating ? "destructive-ghost" : "ghost"}
                    // The canvas: the kit's 28 px control, as Send and the model button, the
                    // same on every window (SIZE-01, SIZE-02).
                    size={surface === "canvas" ? "icon-sm" : "icon"}
                    className={
                        surface === "canvas" && !dictating ? "text-muted-foreground" : undefined
                    }
                    onClick={toggle}
                    // A second press while the prompt is open would only queue another request.
                    disabled={disabled || (!dictating && (audioPending || audioBlocked))}
                    aria-label={
                        dictating
                            ? t("chat.voiceInputButton.stopVoiceInput")
                            : (title ?? modeHint(effective))
                    }
                >
                    {dictating ? (
                        <Stop size={14} weight="fill" />
                    ) : (
                        modeIcon(effective, highlighted)
                    )}
                </Button>
            </SimpleTooltip>
            {available.length > 1 && !dictating && !audioPending ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild disabled={disabled}>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("chat.voiceInputButton.voiceInputMode")}
                            className="px-1"
                        >
                            <CaretDown size={12} />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuRadioGroup
                            value={effective}
                            onValueChange={(key) => setMode(key as VoiceMode)}
                        >
                            {menuItems.map((item) => (
                                <DropdownMenuRadioItem key={item.key} value={item.key}>
                                    <span className="flex items-center gap-2">
                                        {item.icon}
                                        {item.label}
                                    </span>
                                </DropdownMenuRadioItem>
                            ))}
                        </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
        </div>
    )
}

export default VoiceInputButton
