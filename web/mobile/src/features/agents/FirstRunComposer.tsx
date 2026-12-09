import type {MutableRefObject} from "react"

import {ChatComposer, type ComposerFeatures} from "@agenta/chat/components"
import type {useComposerAttachments} from "@agenta/chat/hooks"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import agentsFirstRun from "@agenta/i18n/catalogs/agents.firstRun"
import {Button} from "@agenta/ui/ui"
import {ArrowRightIcon} from "@phosphor-icons/react"

/** Describing an agent to create: files ride along; there is no chat to command yet. */
const CREATE_FEATURES: Partial<ComposerFeatures> = {
    dictation: false,
    quotes: false,
    agentChip: false,
    modelPicker: false,
    slash: false,
    mention: false,
}

/**
 * The create surface's composer: describe an agent, send, and it exists.
 *
 * `HomeTaskComposer` cannot serve this — it runs a task with an agent that ALREADY exists, and
 * with none to pick it disables itself. So this binds the same underlying `ChatComposer` to the
 * create path instead: the first submit runs the shared mint+commit core, stashes what was typed
 * as the session's pending task, and lands in the chat that sends it. From there the connect-model
 * gate takes over — on a keyless project the message parks and the strip asks for a key.
 */
export const FirstRunComposer = ({
    inputRef,
    attachments,
    creating,
    onCreate,
}: {
    /** Owned by the screen, so it can refill the editor after a failed create. */
    inputRef: MutableRefObject<RichChatInputHandle | null>
    /** Owned by the screen: staged files ride into the create alongside the text. */
    attachments: ReturnType<typeof useComposerAttachments>
    creating: boolean
    onCreate: (text: string) => Promise<void>
}) => {
    const t = useT(agentsFirstRun)
    const start = async (text: string) => {
        if (!text.trim()) return
        await onCreate(text)
    }

    return (
        <ChatComposer
                inputRef={inputRef}
                onSubmit={start}
                attachments={attachments}
                features={CREATE_FEATURES}
                placeholder={t("agents.firstRun.placeholder")}
                disabled={creating}
                // The desktop names the action instead of showing a bare send arrow: this composer
                // CREATES an agent, it does not send a message to one that exists.
                hideSendButton
                trailing={
                    <Button
                        size="sm"
                        disabled={creating}
                        onClick={() => void start(inputRef.current?.getMarkdown() ?? "")}
                    >
                        {creating ? t("agents.firstRun.creating") : t("agents.firstRun.create")}
                        <ArrowRightIcon size={14} />
                    </Button>
                }
            />
    )
}
