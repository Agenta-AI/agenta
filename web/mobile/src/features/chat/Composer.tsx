import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type MutableRefObject,
    type ReactNode,
} from "react"

import {canRestoreRefusedSend, describeAccepted, isComposerRunStoppable} from "@agenta/chat/assets"
import {
    AttachmentDropOverlay,
    ChatComposer,
    type ComposerAgent,
    type ComposerFeatures,
} from "@agenta/chat/components"
import {
    stagedFilesToOutbound,
    useChatSlashCommands,
    useComposerDraft,
    type ComposerAttachment,
    type useComposerAttachments,
} from "@agenta/chat/hooks"
import type {PaletteSection} from "@agenta/editor/palette"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import chatMobileComposerCatalog from "@agenta/i18n/catalogs/chat.mobileComposer"
import {projectIdAtom} from "@agenta/shared/state"
import {dismissSoftKeyboardAfterSend} from "@agenta/ui/hooks"
import type {FileUIPart} from "ai"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"

import {ContentRail} from "@/components/ContentRail"
import {cn} from "@/lib/utils"

import {useProjectPermission} from "../context/useProjectPermission"

import {useIsBuilderChat} from "./builderChat"
import {useConversationRole} from "./conversationRole"
import {sendRefusalMessage} from "./sessionReadOnly"
import {useComposerPrefill} from "./useComposerPrefill"
import {useManageModelProviders} from "./useManageModelProviders"

// Loaded on the first "Add a model provider" that the pane cannot take.
const ProvidersDrawer = dynamic(
    () => import("./RunErrorProviderDrawer").then((m) => m.RunErrorProviderDrawer),
    {ssr: false},
)

interface SendInput {
    text: string
    parts?: FileUIPart[]
    stagedFiles?: ComposerAttachment[]
}

/**
 * The session composer: the one `ChatComposer`, pinned in the screen footer, plus the send
 * transport. Staged files upload to the session store and ride the send as reference parts.
 */
export const Composer = ({
    entityId,
    sessionId,
    attachments,
    onSend,
    onRefusedOverDraft,
    disabled = false,
    sendDisabled = false,
    sendDisabledReason,
    waitingOnUser = false,
    skipRequests = 0,
    onDraftChange,
    streaming = false,
    stopping = false,
    onStop,
    inputBusy = streaming,
    inputRef,
    modelPickerRef,
    placeholder,
    agentName,
    hasTurns,
    onNewSession,
    header,
    notice,
    features,
    slashSections,
    agent,
    sendError,
    onDismissSendError,
    className,
}: {
    /** The agent revision the `/` list reads and writes (model, permissions, skills). */
    entityId: string
    sessionId: string
    /** Owned by the screen: a refusal after the send resolved restores the tray from outside. */
    attachments: ReturnType<typeof useComposerAttachments>
    onSend: (input: SendInput) => void | Promise<void>
    /** A send refused after a newer draft was typed: the host keeps it so neither is lost. */
    onRefusedOverDraft?: (input: {text: string; parts?: FileUIPart[]}) => void
    disabled?: boolean
    /** Typing stays on and Send is off: the agent's model needs setup. */
    sendDisabled?: boolean
    /** Why Send is off, for its tooltip. */
    sendDisabledReason?: string
    waitingOnUser?: boolean
    /** This chat's open requests a message skips, for Send's tooltip. */
    skipRequests?: number
    /** Whether the draft has text: an approval's Approve yields to Send while it does. */
    onDraftChange?: (hasText: boolean) => void
    streaming?: boolean
    stopping?: boolean
    onStop?: () => void
    inputBusy?: boolean
    /** Lets the host write into the input (a rewind puts the message back to edit). */
    inputRef?: MutableRefObject<RichChatInputHandle | null>
    /** Filled with a function that opens the model menu ("Switch model" on the credit strip). */
    modelPickerRef?: MutableRefObject<(() => void) | null>
    placeholder?: string
    agentName?: string | null
    /** The session has turns: the builder page's new chat sits lower. */
    hasTurns?: boolean
    /** Starts a fresh session: the `/` list offers no /new without it. */
    onNewSession?: () => void
    /** Inside the composer, above the field (the builder's context chip). */
    header?: ReactNode
    /** The setup notice inside the composer's shell (model setup, provider gate). */
    notice?: ReactNode
    /** What this host turns off. */
    features?: Partial<ComposerFeatures>
    /** The host's own `/` list, in place of the agent's commands (the builder's agents). */
    slashSections?: PaletteSection[]
    /** The Builder page's agent chip. */
    agent?: ComposerAgent
    /** A send the session refused after it left: shown in the banner. */
    sendError?: string | null
    onDismissSendError?: () => void
    className?: string
}) => {
    const t = useT(chatMobileComposerCatalog)
    const builderChat = useIsBuilderChat()
    const role = useConversationRole()
    const pageNewChat = builderChat && role === "page" && !hasTurns
    const ownInputRef = useRef<RichChatInputHandle | null>(null)
    const richInputRef = inputRef ?? ownInputRef
    const ownModelRef = useRef<(() => void) | null>(null)
    const modelMenuRef = modelPickerRef ?? ownModelRef
    // A tab switch is a route change here, so the draft carries unsent text across it.
    const draft = useComposerDraft({sessionId, richInputRef})
    // The config panel's "Create with AI" writes its starter prompt here.
    useComposerPrefill(richInputRef)

    const slash = useChatSlashCommands({
        entityId,
        onNewSession,
        onOpenModel: useCallback(() => modelMenuRef.current?.(), [modelMenuRef]),
    })
    const providers = useManageModelProviders()
    // A reader who cannot add a provider gets no "Add a model provider" row (model state).
    const canAddProvider = useProjectPermission(useAtomValue(projectIdAtom) ?? "", "edit_secret")

    // A refused send the composer caught itself; the screen's late refusals arrive as `sendError`.
    const [ownError, setOwnError] = useState<string | null>(null)
    const errorMessage = ownError ?? sendError ?? null
    const dismissError = () => {
        setOwnError(null)
        onDismissSendError?.()
    }

    // Held until the draft and tray leave the composer, not for the whole send.
    const sending = useRef(false)
    const stoppable = isComposerRunStoppable({
        localStreaming: streaming,
        serverBusy: inputBusy,
        waitingOnUser,
    })

    const submit = (text: string): false | Promise<boolean> => {
        // Enter and Send can both fire while an upload is in flight; a second pass would resend.
        if (sendDisabled || sending.current) return false
        sending.current = true
        let held = true
        const release = () => {
            if (!held) return
            held = false
            sending.current = false
        }
        setOwnError(null)
        onDismissSendError?.()
        // The reply is what you want to see next: close the on-screen keyboard after the clear.
        dismissSoftKeyboardAfterSend(() => richInputRef.current?.blur())
        return runSubmit(text, release).finally(release)
    }

    const runSubmit = async (text: string, release: () => void): Promise<boolean> => {
        const staged = attachments.files
        let parts: FileUIPart[] | undefined
        let sendText = text
        let cleared = false
        try {
            // Throws on a file whose upload has not settled (reachable through Enter).
            ;({text: sendText, parts} = stagedFilesToOutbound(text, staged, sessionId))
            // The message leaves the composer before the send can fail; every refusal puts it back.
            draft.clearDraft()
            attachments.clearAttachments(staged.map((file) => file.uid))
            cleared = true
            release()
            await onSend({text: sendText, parts, stagedFiles: staged})
            return true
        } catch (error: unknown) {
            setOwnError(sendRefusalMessage(error))
            // Never over a draft typed while this send was pending: the host keeps it instead.
            if (cleared && !canRestoreRefusedSend(richInputRef.current)) {
                onRefusedOverDraft?.({text, parts})
                return false
            }
            if (cleared) void richInputRef.current?.setMarkdown(text)
            attachments.restoreAttachments(staged)
            return false
        }
    }

    // A drop anywhere on the canvas lands in the composer; the overlay paints over the composer.
    const attachmentsBlocked = () => disabled
    const dropHostRef = useRef<HTMLDivElement>(null)
    const dropHandlersRef = useRef(attachments.bindDropTarget(attachmentsBlocked))
    dropHandlersRef.current = attachments.bindDropTarget(attachmentsBlocked)
    useEffect(() => {
        const host = dropHostRef.current?.closest(".ag-canvas")
        if (!host) return
        const enter = (e: Event) => dropHandlersRef.current.onDragEnter(e as never)
        const over = (e: Event) => dropHandlersRef.current.onDragOver(e as never)
        const leave = (e: Event) => dropHandlersRef.current.onDragLeave(e as never)
        const drop = (e: Event) => dropHandlersRef.current.onDrop(e as never)
        host.addEventListener("dragenter", enter)
        host.addEventListener("dragover", over)
        host.addEventListener("dragleave", leave)
        host.addEventListener("drop", drop)
        return () => {
            host.removeEventListener("dragenter", enter)
            host.removeEventListener("dragover", over)
            host.removeEventListener("dragleave", leave)
            host.removeEventListener("drop", drop)
        }
    }, [])

    return (
        <div
            className={cn(
                // 8px from a phone's edges (the board); 16px each side on wider screens, as the transcript.
                "bg-background shrink-0 px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:px-4 md:pb-4",
                pageNewChat && "md:pb-6 md:pt-0",
                className,
            )}
        >
            <ContentRail>
                {/* Rounded as the shell, so the drop layer keeps its corners. */}
                <div ref={dropHostRef} className="relative rounded-lg">
                    <AttachmentDropOverlay
                        active={attachments.isDragging}
                        atMax={attachments.atMax}
                        hint={
                            attachments.atMax
                                ? t("chat.mobileComposer.removeOneToAdd")
                                : describeAccepted(attachments.limits)
                        }
                    />
                    <ChatComposer
                        inputRef={richInputRef}
                        features={features}
                        onSubmit={submit}
                        attachments={attachments}
                        attachmentsBlocked={attachmentsBlocked}
                        initialMarkdown={draft.initialDraft}
                        onChange={(text) => {
                            draft.handleComposerChange(text)
                            onDraftChange?.(text.trim().length > 0)
                        }}
                        slashCommands={slashSections ?? slash.sections}
                        header={header}
                        notice={notice}
                        agent={agent}
                        model={{
                            groups: slash.modelGroups,
                            selectedKey: slash.currentModelKey,
                            value: slash.currentModel,
                            onPick: (next, option) => slash.applyModel(next, option),
                            onAddProvider: canAddProvider ? providers.open : undefined,
                        }}
                        modelMenuRef={modelMenuRef}
                        error={
                            errorMessage
                                ? {message: errorMessage, retry: true, onDismiss: dismissError}
                                : null
                        }
                        disabled={disabled}
                        sendDisabled={sendDisabled}
                        sendDisabledReason={sendDisabledReason}
                        placeholder={placeholder}
                        agentName={agentName}
                        waitingOnUser={waitingOnUser}
                        skipRequests={skipRequests}
                        streaming={stoppable}
                        stopping={stopping}
                        onStop={onStop}
                    />
                </div>
            </ContentRail>
            {providers.drawerOpen ? <ProvidersDrawer open onClose={providers.closeDrawer} /> : null}
        </div>
    )
}
