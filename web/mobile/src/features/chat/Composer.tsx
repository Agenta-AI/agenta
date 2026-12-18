import {
    useCallback,
    useContext,
    useEffect,
    useRef,
    type MutableRefObject,
    type ReactNode,
} from "react"

import {canRestoreRefusedSend, describeAccepted, isComposerRunStoppable} from "@agenta/chat/assets"
import {
    AttachmentDropOverlay,
    ChatComposer,
    MicPermissionNotice,
    PermissionsPickerPanel,
    RecordingBar,
    VoiceInputButton,
} from "@agenta/chat/components"
import {
    stagedFilesToOutbound,
    useChatSlashCommands,
    useComposerDraft,
    useVoiceComposer,
    type ComposerAttachment,
    type useComposerAttachments,
} from "@agenta/chat/hooks"
import type {RichChatInputHandle, SlashCommandSection} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import chatMobileComposerCatalog from "@agenta/i18n/catalogs/chat.mobileComposer"
import uiLlmProviderCatalog from "@agenta/i18n/catalogs/ui.llmProvider"
import {dismissSoftKeyboardAfterSend} from "@agenta/ui/hooks"
import type {FileUIPart} from "ai"
import {AnimatePresence, motion} from "motion/react"
import dynamic from "next/dynamic"

import {ContentRail} from "@/components/ContentRail"
import {useMotionPresets} from "@/lib/motion/presets"
import {cn} from "@/lib/utils"

import {AgentPanelContext} from "../agent-layout/agentPanelContext"

import {useIsBuilderChat} from "./builderChat"
import {ComposerModelButton} from "./ComposerModelButton"
import {ComposerModelPanel} from "./ComposerModelPanel"
import {useConversationRole} from "./conversationRole"
import {sendRefusalRejections} from "./sessionReadOnly"
import {useComposerPrefill} from "./useComposerPrefill"
import {useManageModelProviders} from "./useManageModelProviders"
import {useModelPanelPlacement} from "./useModelPanelPlacement"

// Loaded on the first "Manage model providers" that the pane cannot take.
const ProvidersDrawer = dynamic(
    () => import("./RunErrorProviderDrawer").then((m) => m.RunErrorProviderDrawer),
    {ssr: false},
)

/**
 * The mobile composer shell — the SAME `ChatComposer` the desktop dock renders (lazy rich
 * input, paperclip, attachments tray, queue-aware placeholder), pinned in the screen footer.
 * This wrapper owns only mobile chrome (the safe-area bar + content rail) and the send
 * transport: staged attachments upload to the sessions attachment store and ride the send as
 * reference file parts, exactly like desktop.
 *
 * Voice rides the same slots the desktop dock uses — the mic in `extraPrefix`, the recording
 * takeover over the input, the permission notice above it — so dictation and voice messages
 * behave identically on both surfaces and stay behind one per-user setting.
 */
export const Composer = ({
    entityId,
    sessionId,
    attachments,
    onSend,
    onSteer,
    onRefusedOverDraft,
    disabled = false,
    sendDisabled = false,
    waitingOnUser = false,
    streaming = false,
    stopping = false,
    onStop,
    inputBusy = streaming,
    inputRef,
    modelPickerRef,
    placeholder,
    suggestedReply,
    agentName,
    hasTurns,
    onNewSession,
    headerExtra,
    hideSlashCommands = false,
    slashSections,
    modelButtonHidden = false,
    className,
}: {
    /** The agent revision the `/` palette reads and writes (model, permissions, skills). */
    entityId: string
    sessionId: string
    /** Owned by the screen, not here: a refusal that arrives after the send resolved restores the
     * tray from outside this component (`restoreRefusedSend`), the same division the desktop uses. */
    attachments: ReturnType<typeof useComposerAttachments>
    onSend: (input: {
        text: string
        parts?: FileUIPart[]
        stagedFiles?: ComposerAttachment[]
    }) => void | Promise<void>
    onSteer?: (input: {
        text: string
        parts?: FileUIPart[]
        stagedFiles?: ComposerAttachment[]
    }) => void | Promise<void>
    /** A send refused after a newer draft was typed: the host keeps it so neither is lost. */
    onRefusedOverDraft?: (input: {text: string; parts?: FileUIPart[]}) => void
    /** No resolvable agent yet, or the screen is still hydrating. */
    disabled?: boolean
    /** Typing stays on and Send is off: the agent's model needs setup. */
    sendDisabled?: boolean
    /** The run is parked on the user (pending approval) — sends will queue. */
    waitingOnUser?: boolean
    /** A run is streaming from this device — the send button becomes Stop. */
    streaming?: boolean
    /** The durable Stop request has not settled yet. */
    stopping?: boolean
    onStop?: () => void
    inputBusy?: boolean
    /** Lets the host write into the input — a rewind puts the rewound message back to edit. */
    inputRef?: MutableRefObject<RichChatInputHandle | null>
    /** Lets the host open the `/model` picker, as the low-credit strip's "Switch model" does. */
    modelPickerRef?: MutableRefObject<(() => void) | null>
    /** Full placeholder override — used when the composer is gated (no model key). */
    placeholder?: string
    /** The agent's recommended next message: Tab types it in (see `ChatComposer`). */
    suggestedReply?: {text: string; onAccept: () => void} | null
    /** The agent this chat talks to: the placeholder reads "Message <agent>". */
    agentName?: string | null
    /** The session already has turns: the key hints move from chips into the placeholder. */
    hasTurns?: boolean
    /** Starts a fresh session — the palette offers no /new row without it. */
    onNewSession?: () => void
    /** Inside the input frame, above the editor (the builder's context chip). */
    headerExtra?: ReactNode
    /**
     * No `/` palette. Its commands change the configuration of `entityId`, and the builder chat's
     * agent is the platform's builder, whose model and permissions are not the person's to change.
     */
    hideSlashCommands?: boolean
    /** The host's own `/` palette, in place of the agent's commands (the builder's agents). */
    slashSections?: SlashCommandSection[]
    /**
     * The model needs setup (the "Connect a model" strip shows): no model button. The button
     * shows with no palette too: the builder chats pick the builder's model with it.
     */
    modelButtonHidden?: boolean
    /** The dock's padding where the host places the composer (merged over the default). */
    className?: string
}) => {
    const t = useT(chatMobileComposerCatalog, uiLlmProviderCatalog)
    // The builder page's new chat draws a taller box with a smaller paperclip.
    const builderChat = useIsBuilderChat()
    const role = useConversationRole()
    const pageNewChat = builderChat && role === "page" && !hasTurns
    // The session composer next to an open builder panel takes the builder composer's height:
    // the builder's context chip row is 36 px. Null outside the agent layout.
    const panel = useContext(AgentPanelContext)
    const besideBuilder = !builderChat && panel?.content === "builder" && !panel.phone
    const ownInputRef = useRef<RichChatInputHandle | null>(null)
    const richInputRef = inputRef ?? ownInputRef
    // A tab switch is a route change here, so the whole composer unmounts — the per-session
    // draft is what carries unsent text across it.
    const draft = useComposerDraft({sessionId, richInputRef})
    // The config panel's "Create with AI" writes its starter prompt here.
    useComposerPrefill(richInputRef)

    // The `/` palette and its pickers open above the composer box, where the palette was. /new
    // mirrors the session rail's `+`, exactly as it does on the desktop.
    // A tap outside is a deliberate move elsewhere — the one close that must not pull focus back.
    const skipFocusRestoreRef = useRef(false)
    // An Escape that closed a list the model button opened: focus goes back to that button.
    const escapeClosedRef = useRef(false)
    const modelButtonRef = useRef<HTMLButtonElement>(null)
    const slash = useChatSlashCommands({
        entityId,
        onNewSession,
        // The list's search takes the caret; a still-focused Lexical editor would take it back on
        // its next reconcile.
        onPickerOpen: useCallback(() => {
            richInputRef.current?.blur()
        }, [richInputRef]),
    })
    const openModelPicker = slash.openModelPicker
    const pickerAnchorRef = useRef<HTMLDivElement>(null)
    const modelPlacement = useModelPanelPlacement(
        slash.picker === "model",
        pickerAnchorRef,
        Boolean(hasTurns),
    )
    // Focus can only return AFTER the picker unmounts — a focus() in the handler is undone when
    // the still-focused panel leaves the DOM.
    const hadPickerRef = useRef(slash.picker)
    useEffect(() => {
        const had = hadPickerRef.current
        hadPickerRef.current = slash.picker
        if (!had || slash.picker) return
        if (skipFocusRestoreRef.current) {
            skipFocusRestoreRef.current = false
            return
        }
        const escaped = escapeClosedRef.current
        escapeClosedRef.current = false
        // Only a `/` command came from typing. A list opened by a button leaves the editor alone,
        // so a phone keyboard does not pop up after a pick; an Escape returns to the button.
        if (slash.pickerOrigin !== "command") {
            if (escaped) modelButtonRef.current?.focus()
            return
        }
        richInputRef.current?.focus()
    }, [richInputRef, slash.picker, slash.pickerOrigin])
    // Stable: both panels register document-level listeners keyed on these.
    const closePicker = slash.closePicker
    const dismissPicker = useCallback(
        (reason: "escape" | "outside") => {
            if (reason === "outside") skipFocusRestoreRef.current = true
            escapeClosedRef.current = reason === "escape"
            closePicker()
        },
        [closePicker],
    )
    // The picker consumed the `/` that opened it, so stepping back puts it back. Insert, not
    // setMarkdown: the rest of the message is still there.
    const backToCommands = useCallback(() => {
        closePicker()
        richInputRef.current?.insertText("/")
    }, [closePicker, richInputRef])
    const providers = useManageModelProviders()
    const openManageProviders = providers.open
    const openProviders = useCallback(() => {
        closePicker()
        openManageProviders()
    }, [closePicker, openManageProviders])
    // No button while the model needs setup, or with no model or no list to pick from.
    const modelButtonModel =
        !modelButtonHidden && slash.modelGroups.length > 0 ? slash.currentModel : null
    useEffect(() => {
        // "Switch model" opens the same list as the model button, and only where the button is.
        if (!modelPickerRef || !modelButtonModel) return
        modelPickerRef.current = openModelPicker
        return () => {
            modelPickerRef.current = null
        }
    }, [modelPickerRef, openModelPicker, modelButtonModel])
    // Held until the draft and tray leave the composer, not for the whole send.
    const sending = useRef(false)
    const presets = useMotionPresets()
    const stoppable = isComposerRunStoppable({
        localStreaming: streaming,
        serverBusy: inputBusy,
        waitingOnUser,
    })

    /**
     * `extraFiles` are takes that never entered the tray (a voice message sent outright), so
     * they upload here before the send — the same seam the desktop dock uses.
     */
    const submit = (
        text: string,
        extraFiles: File[] = [],
        policy: "queue" | "steer" = "queue",
    ): false | Promise<boolean> => {
        // Enter and the send button (and a voice take completing) can all fire while an upload
        // is still in flight; a second pass would re-send the same staged tray. Returning false
        // synchronously keeps the text in the editor.
        if (sendDisabled || sending.current) {
            if (extraFiles.length) attachments.addFiles(extraFiles)
            return false
        }
        sending.current = true
        // Once only: a later send may hold the lock by the time this one settles.
        let held = true
        const release = () => {
            if (!held) return
            held = false
            sending.current = false
        }
        // The message is written; anything still coming in belongs to no draft.
        voice.endDictation()
        // Close the on-screen keyboard. It covered the transcript while you typed, and the reply
        // to the message you just sent is the thing you want to see next. The helper defers the
        // blur past the editor's own clear, whose reconcile would otherwise re-focus the input and
        // pop the keyboard straight back up.
        dismissSoftKeyboardAfterSend(() => richInputRef.current?.blur())
        return runSubmit(text, extraFiles, policy, release).finally(release)
    }

    const runSubmit = async (
        text: string,
        extraFiles: File[],
        policy: "queue" | "steer",
        release: () => void,
    ): Promise<boolean> => {
        const staged = attachments.files
        const uploadedExtras = extraFiles.length
            ? await attachments.uploadExtraFiles(extraFiles)
            : []
        // A failed upload adopts the take into the tray; hold the send so nothing is lost.
        if (!uploadedExtras) return false
        const outbound = [...staged, ...uploadedExtras]
        let parts: FileUIPart[] | undefined
        let sendText = text
        let cleared = false
        try {
            // `stagedFilesToParts` THROWS on a file whose upload hasn't settled — reachable via
            // Enter, which the send button's `sendDisabled` guard doesn't cover.
            // Files over the attachment cap went to the session drive; the text names them.
            ;({text: sendText, parts} = stagedFilesToOutbound(text, outbound, sessionId))
            // The message leaves the composer HERE, before the send can fail: draft and tray go
            // now, and every refusal path puts them back afterwards (the catch below for an early
            // one, the screen's `restoreRefusedSend` for a late one). Clearing after the await let
            // a late refusal restore the tray first and this cleanup then remove it (#6697), and
            // holding the chips until admission read as "the attachment didn't go" (#6777).
            draft.clearDraft()
            attachments.clearAttachments(staged.map((file) => file.uid))
            cleared = true
            release()
            if (policy === "steer" && onSteer)
                await onSteer({text: sendText, parts, stagedFiles: outbound})
            else await onSend({text: sendText, parts, stagedFiles: outbound})
            return true
        } catch (error: unknown) {
            // Nothing consumes this promise (RichChatInput's submit is fire-and-forget), so an
            // uncaught rejection would leave the user with no message, no error, and no idea a
            // send even failed. Put the text and the tray back, and say so through the
            // composer's own inline channel. `outbound`, not `staged`: a voice take never sat in
            // the tray, and restoring it there is what makes it retryable. Idempotent: a throw
            // before the clear leaves the tray as it was.
            attachments.setRejections(sendRefusalRejections(error))
            // Never over a draft typed while this send was pending: the host keeps it instead.
            if (cleared && !canRestoreRefusedSend(richInputRef.current)) {
                onRefusedOverDraft?.({text, parts})
                return false
            }
            if (cleared) void richInputRef.current?.setMarkdown(text)
            attachments.restoreAttachments(outbound)
            return false
        }
    }

    const voice = useVoiceComposer({
        richInputRef,
        stagedCount: attachments.files.length,
        onAttach: (file) => attachments.addFiles([file]),
        onSendVoiceMessage: (file) => void submit("", [file]),
    })
    const {
        voiceRecorder,
        voiceWillSend,
        startVoiceMessage,
        dictationStopRef,
        dictating,
        setDictating,
        setDictationError,
        micError,
        dismissMicError,
    } = voice

    // A drop or paste landing mid-take could take the tray slot the recording needs, and an
    // unusable composer is a dead end for a file.
    const attachmentsBlocked = () => voiceRecorder.active || disabled

    // Desktop accepts a drop anywhere on the canvas and highlights only the composer. Mobile owns
    // no element above itself, so it reaches for the shared `.ag-canvas` root and binds there —
    // the overlay still paints over the composer alone.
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
        // 16 px under the box, 24 px in the builder page's new chat, 20 px on a phone.
        <div
            className={cn(
                // 16 px each side on every window, as the transcript: the composer and the
                // messages share one column and both edges.
                "bg-background shrink-0 px-4 pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:pb-4",
                // The ideas sit 10 px over the box, and 24 px stay under it.
                pageNewChat && "md:pb-6 md:pt-0",
                // A parked card holds the one primary action: Send goes quiet.
                waitingOnUser &&
                    "[--ag-composer-send-bg:var(--secondary)] [--ag-composer-send-fg:var(--foreground)] [--ag-composer-send-hover-bg:var(--accent)]",
                className,
            )}
        >
            <ContentRail>
                <MicPermissionNotice
                    open={!!micError && !voiceRecorder.active}
                    message={micError}
                    onDismiss={dismissMicError}
                />
                <div ref={dropHostRef} className="relative">
                    <AttachmentDropOverlay
                        active={attachments.isDragging}
                        atMax={attachments.atMax}
                        hint={
                            attachments.atMax
                                ? t("chat.mobileComposer.removeOneToAdd", {
                                      count: attachments.limits.maxCount,
                                  })
                                : describeAccepted(attachments.limits)
                        }
                    />
                    <div ref={pickerAnchorRef} className="relative">
                        <AnimatePresence initial={false}>
                            {slash.picker === "permissions" ? (
                                <motion.div
                                    key="permissions"
                                    variants={presets.crossfade}
                                    initial="initial"
                                    animate="animate"
                                    exit="exit"
                                    className="absolute inset-x-0 bottom-full z-50 mb-2"
                                >
                                    <PermissionsPickerPanel
                                        current={slash.currentPermission}
                                        options={slash.permissionOptions}
                                        onApply={slash.applyPermission}
                                        onDismiss={dismissPicker}
                                        onBackToCommands={backToCommands}
                                    />
                                </motion.div>
                            ) : null}
                        </AnimatePresence>
                        <AnimatePresence initial={false}>
                            {slash.picker === "model" ? (
                                <motion.div
                                    key="model"
                                    variants={presets.crossfade}
                                    initial="initial"
                                    animate="animate"
                                    exit="exit"
                                    // A normal popover at the model button, not the composer's width.
                                    className={cn(
                                        "absolute right-0 z-50 w-popover-lg max-w-full",
                                        modelPlacement.down ? "top-full mt-2" : "bottom-full mb-2",
                                    )}
                                >
                                    {/* A pick writes the agent config; auto-save commits it. */}
                                    <ComposerModelPanel
                                        groups={slash.modelGroups}
                                        selectedKey={slash.currentModelKey}
                                        value={slash.currentModel}
                                        onPick={(next, option) => slash.applyModel(next, option)}
                                        onDismiss={dismissPicker}
                                        onManageProviders={openProviders}
                                        onBackToCommands={
                                            slash.pickerOrigin === "command"
                                                ? backToCommands
                                                : undefined
                                        }
                                        triggerRef={modelButtonRef}
                                        maxHeight={modelPlacement.maxHeight}
                                    />
                                </motion.div>
                            ) : null}
                        </AnimatePresence>
                        <ChatComposer
                            inputRef={richInputRef}
                            surface="canvas"
                            // A two-line text area, the box 112 px high. Beside the builder
                            // panel, 34 px plus its 36 px chip row.
                            minHeightClassName={
                                pageNewChat
                                    ? "min-h-15"
                                    : besideBuilder
                                      ? "min-h-[70px]"
                                      : undefined
                            }
                            smallAttach={pageNewChat}
                            onSubmit={submit}
                            fileMentions
                            attachments={attachments}
                            attachmentsBlocked={attachmentsBlocked}
                            initialMarkdown={draft.initialDraft}
                            onChange={draft.handleComposerChange}
                            slashCommands={
                                slashSections ?? (hideSlashCommands ? undefined : slash.sections)
                            }
                            headerExtra={headerExtra}
                            beforeSend={
                                modelButtonModel ? (
                                    <>
                                        <ComposerModelButton
                                            groups={slash.modelGroups}
                                            selectedKey={slash.currentModelKey}
                                            modelId={modelButtonModel}
                                            open={slash.picker === "model"}
                                            disabled={disabled}
                                            onOpen={openModelPicker}
                                            onClose={closePicker}
                                            buttonRef={modelButtonRef}
                                        />
                                        {/* A 1px line sets the model off from Send, as in the session header. */}
                                        <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
                                    </>
                                ) : null
                            }
                            disabled={disabled}
                            sendDisabled={sendDisabled}
                            composerDisabled={disabled}
                            dictating={dictating}
                            dictationAnalyserRef={voice.dictationAnalyserRef}
                            placeholder={placeholder}
                            suggestedReply={suggestedReply}
                            agentName={agentName}
                            hasTurns={hasTurns}
                            waitingOnUser={waitingOnUser}
                            streaming={stoppable}
                            stopping={stopping}
                            onStop={onStop}
                            extraPrefix={
                                <VoiceInputButton
                                    inputRef={richInputRef}
                                    onStartAudio={startVoiceMessage}
                                    audioSupported={voiceRecorder.supported}
                                    audioPending={voiceRecorder.pending}
                                    // This surface reads no model catalog, so it does not claim
                                    // the agent can or cannot hear — the menu stays neutral.
                                    audioPerceivable={null}
                                    attachmentsFull={attachments.atMax}
                                    onDictationError={setDictationError}
                                    onDictatingChange={setDictating}
                                    stopRef={dictationStopRef}
                                    disabled={disabled}
                                    surface="canvas"
                                />
                            }
                        />
                    </div>
                    <AnimatePresence initial={false}>
                        {voiceRecorder.takeoverVisible ? (
                            <motion.div
                                key="recording"
                                variants={presets.crossfade}
                                initial="initial"
                                animate="animate"
                                exit="exit"
                                className="pointer-events-none absolute inset-0 flex justify-center"
                            >
                                <RecordingBar
                                    recorder={voiceRecorder}
                                    willSend={voiceWillSend}
                                    className="h-full w-full"
                                />
                            </motion.div>
                        ) : null}
                    </AnimatePresence>
                </div>
            </ContentRail>
            {providers.drawerOpen ? <ProvidersDrawer open onClose={providers.closeDrawer} /> : null}
        </div>
    )
}
