import {useCallback, useEffect, useRef, useState, type RefObject} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {dictationLanguageAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {useDictationAnalyser} from "./useDictationAnalyser"
import {useHardwareKeyboard} from "./useHardwareKeyboard"
import {usePushToTalk} from "./usePushToTalk"
import {useVoiceInput} from "./useVoiceInput"

/**
 * Dictation for the one composer: speech streams into the editor's dictation session, Done keeps
 * the words, Cancel drops them, and holding Ctrl Option talks. The mic error goes to the banner.
 */
export function useComposerDictation({
    inputRef,
    rootRef,
    enabled,
}: {
    inputRef: RefObject<RichChatInputHandle | null>
    /** The composer root: push-to-talk listens only while it is on screen. */
    rootRef: RefObject<HTMLElement | null>
    enabled: boolean
}) {
    const voice = useVoiceInput(useAtomValue(dictationLanguageAtom))
    const hasKeyboard = useHardwareKeyboard()
    // A second mic consumer can interrupt recognition on phones; the wave stays flat there.
    const analyserRef = useDictationAnalyser(voice.recording && hasKeyboard)
    const [startedAt, setStartedAt] = useState<number | null>(null)
    const cancelledRef = useRef(false)

    const start = useCallback(() => {
        if (!voice.start()) return
        cancelledRef.current = false
        inputRef.current?.beginDictation()
        setStartedAt(Date.now())
    }, [inputRef, voice.start])

    const done = useCallback(() => voice.stop(), [voice.stop])

    const cancel = useCallback(() => {
        cancelledRef.current = true
        inputRef.current?.cancelDictation()
        voice.stop()
    }, [inputRef, voice.stop])

    // Unguarded: the last final result can land in the same commit that ends the session.
    useEffect(() => {
        inputRef.current?.updateDictation(voice.finalText, voice.interimText)
    }, [voice.active, voice.finalText, voice.interimText, inputRef])

    // Settle once the recogniser has really stopped: it sends a last final result on the way out.
    const wasActive = useRef(false)
    useEffect(() => {
        if (wasActive.current && !voice.active) {
            if (!cancelledRef.current) inputRef.current?.endDictation()
            inputRef.current?.focus()
        }
        wasActive.current = voice.active
    }, [voice.active, inputRef])

    useEffect(() => {
        if (!voice.recording) setStartedAt(null)
    }, [voice.recording])

    usePushToTalk({enabled: enabled && voice.supported, rootRef, onStart: start, onStop: done})

    return {
        supported: enabled && voice.supported,
        /** Intent, not the recogniser's state: the editor unlocks the moment Done is pressed. */
        recording: voice.recording,
        startedAt,
        analyserRef: hasKeyboard ? analyserRef : undefined,
        error: voice.error,
        dismissError: voice.reset,
        start,
        done,
        cancel,
    }
}

export type ComposerDictation = ReturnType<typeof useComposerDictation>
