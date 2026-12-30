import {useEffect, type RefObject} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {useAtom} from "jotai"

import {composeWithStarterPrompt} from "./composerPrefill"

/**
 * Writes the config panel's "Create with AI" starter prompt into this composer, with the caret
 * after it, ready for the user to finish the sentence. The page's own chat calls it (the agent's
 * session, or the builder page), never the Builder panel beside an agent: the agent the user
 * configures takes the task.
 */
export const useComposerPrefill = (
    richInputRef: RefObject<RichChatInputHandle | null>,
    /** False while this chat takes no message: the request then waits for one that does. */
    enabled = true,
) => {
    const [request, setRequest] = useAtom(composerPrefillRequestAtom)
    useEffect(() => {
        if (!request || !enabled) return
        // The rich input mounts lazily and signals nothing when it is ready, so wait for its
        // handle. The request stays set until the text lands: a pick made while the
        // conversation is still loading is applied once the composer arrives, not dropped.
        let timer = 0
        const apply = () => {
            const input = richInputRef.current
            if (!input) {
                timer = window.setTimeout(apply, 100)
                return
            }
            const next = composeWithStarterPrompt(input.getMarkdown(), request.text)
            void input.setMarkdown(next).then(() => {
                // `setMarkdown` drops a trailing space, so it goes in as typed text. This also
                // focuses the input.
                input.insertText(" ")
                setRequest((current) => (current?.id === request.id ? null : current))
            })
        }
        // Deferred, so a mount that is torn down at once (React's development double mount)
        // cancels it instead of writing the prompt twice.
        timer = window.setTimeout(apply, 0)
        return () => window.clearTimeout(timer)
    }, [request, enabled, richInputRef, setRequest])
}
