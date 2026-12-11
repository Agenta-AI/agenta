/** The chat composer for every host; `features` turns each part off with its menu row and key. */
import {
    Suspense,
    lazy,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type MutableRefObject,
    type ReactNode,
    type RefObject,
} from "react"

import type {PaletteSection} from "@agenta/editor/palette"
import {
    registerQuoteSubmit,
    removeQuote,
    revealQuote,
    useStagedQuotes,
} from "@agenta/editor/quote-selection"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {isOverlayOpen, pushToTalkLabel} from "@agenta/shared/utils"
import {useIsCompactWindow, useIsTouch} from "@agenta/ui/hooks"
import {
    Button,
    cn,
    Kbd,
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@agenta/ui/ui"
import {Microphone} from "@phosphor-icons/react"

import {acceptAttrFor} from "../assets/attachmentRules"
import {withStagedQuotes, type QuotedSend} from "../assets/quotedSubmit"
import type {useComposerAttachments} from "../hooks/useComposerAttachments"
import {useComposerDictation} from "../hooks/useComposerDictation"
import {useFilePalette} from "../hooks/useFilePalette"
import {useHardwareKeyboard} from "../hooks/useHardwareKeyboard"

import {ComposerAgentChip, type ComposerAgent} from "./composer/ComposerAgentChip"
import {ComposerError, type ComposerErrorState} from "./composer/ComposerError"
import {ComposerModelMenu, type ComposerModel} from "./composer/ComposerModelMenu"
import {ComposerPlusMenu} from "./composer/ComposerPlusMenu"
import {ComposerRecorder} from "./composer/ComposerRecorder"
import {resolveComposerFeatures, type ComposerFeatures} from "./composer/features"
import ComposerAttachments from "./ComposerAttachments"
import ComposerQuotes from "./ComposerQuotes"
import {useStagedFilesViewer} from "./useStagedFilesViewer"

// Lexical is the heaviest dependency of the chat chunk: keep it out of the first paint.
const RichChatInput = lazy(() =>
    import("@agenta/editor/rich-chat-input").then((m) => ({default: m.RichChatInput})),
)

export interface ChatComposerProps {
    /** Resolve `false` when the message did not go out, so staged quotes can be handed back. */
    onSubmit: (text: string) => void | boolean | Promise<void | boolean>
    /** The attachment engine: staging, guardrails, uploads (see useComposerAttachments). */
    attachments: ReturnType<typeof useComposerAttachments>
    /** What this host turns off; everything else is on. */
    features?: Partial<ComposerFeatures>
    inputRef?: RefObject<RichChatInputHandle | null>
    autoFocus?: boolean
    /** Width column for the composer. */
    className?: string
    /** How far the field may grow before it scrolls itself. */
    maxHeightClassName?: string
    disabled?: boolean
    /** Send and Enter are off while typing stays on (an agent whose model needs setup). */
    sendDisabled?: boolean
    /** Why Send is off, for its tooltip ("Set up a model to send"). */
    sendDisabledReason?: string
    hideSendButton?: boolean
    /** The agent this composer talks to: the placeholder reads "Message <agent>". */
    agentName?: string | null
    /** Full placeholder override. */
    placeholder?: string
    /** The run is parked on the user: new sends will queue. */
    waitingOnUser?: boolean
    /** Requests of this chat a message skips: Send's tooltip counts them. */
    skipRequests?: number
    initialMarkdown?: string
    onChange?: (markdown: string) => void
    sending?: boolean
    /** A run is streaming: Send becomes Stop. */
    streaming?: boolean
    stopping?: boolean
    onStop?: () => void
    /** Only the active session owns the global Escape shortcut. */
    stopShortcutEnabled?: boolean
    /** Controls beside Stop while the session is busy (Queue, Steer). */
    busyActions?: {label: string; onSubmit: (text: string) => void}[]
    /** Read at event time: attachments are refused right now. */
    attachmentsBlocked?: () => boolean
    /** Open a viewable file in the host's viewer; omitted, the app's media viewer. */
    onViewAttachment?: (uid: string) => void
    /** Host content inside the shell, above the field (the builder's context chip). */
    header?: ReactNode
    /** After Send (onboarding actions). */
    trailing?: ReactNode
    /** The `/` list's sections. */
    slashCommands?: PaletteSection[]
    /** The model button and menu. */
    model?: ComposerModel
    /** Filled with a function that opens the model menu (`/model`, "Switch model"). */
    modelMenuRef?: MutableRefObject<(() => void) | null>
    /** The Builder's agent chip. */
    agent?: ComposerAgent
    /** A setup notice (model setup, provider gate): the neutral inset banner inside the shell. */
    notice?: ReactNode
    /** A refused send: the banner inside the composer. The draft stays. */
    error?: ComposerErrorState | null
    /** Suspense fallback while the editor chunk loads. */
    fallback?: ReactNode
}

export const ChatComposer = ({
    onSubmit,
    attachments,
    features: featureOverrides,
    inputRef,
    autoFocus,
    className,
    maxHeightClassName,
    disabled,
    sendDisabled,
    sendDisabledReason,
    hideSendButton,
    agentName,
    placeholder,
    waitingOnUser,
    skipRequests = 0,
    initialMarkdown,
    onChange,
    sending,
    streaming,
    stopping,
    onStop,
    stopShortcutEnabled = true,
    busyActions,
    attachmentsBlocked,
    onViewAttachment,
    header,
    notice,
    trailing,
    slashCommands,
    model,
    modelMenuRef,
    agent,
    error,
    fallback,
}: ChatComposerProps) => {
    const t = useT(chatChatComposerCatalog)
    const features = resolveComposerFeatures(featureOverrides)
    const touch = useIsTouch()
    const compact = useIsCompactWindow()
    // A touch keyboard's Enter is the newline; Enter sends only where Shift can be held.
    const hasKeyboard = useHardwareKeyboard()
    // Key tooltips and key hints need a pointer and the room for them.
    const keyHints = !touch && !compact
    const rootRef = useRef<HTMLDivElement>(null)
    const ownInputRef = useRef<RichChatInputHandle | null>(null)
    const editorRef = inputRef ?? ownInputRef

    const {
        uploadsEnabled,
        files,
        rejections,
        limits,
        attachmentsSettled,
        uploadBlockReason,
        addFiles,
        removeFile,
        dismissRejection,
        uploads,
    } = attachments
    const viewStaged = useStagedFilesViewer(files)
    // A failed or refused file holds the send until it is removed; the shell shows the error edge.
    const fileFailed =
        features.attachments &&
        (files.some((file) => file.status === "error") || rejections.length > 0)
    // Send, Enter and Try again wait on the same things and say the same reason.
    const sendHeld = !!sendDisabled || fileFailed || (files.length > 0 && !attachmentsSettled)
    const sendHeldReason = fileFailed
        ? t("chat.chatComposer.removeFailedFile")
        : (uploadBlockReason ?? (sendDisabled ? sendDisabledReason : undefined))
    const fileInputRef = useRef<HTMLInputElement>(null)
    const folderInputRef = useRef<HTMLInputElement>(null)

    const filePalette = useFilePalette({enabled: features.mention})

    // Staged quotes ride out as a blockquote lead-in, so no host send path needs to know them.
    const quoteSessionId = attachments.sessionId
    const stagedQuotes = useStagedQuotes(quoteSessionId)
    const quotes = features.quotes ? stagedQuotes : []
    const withQuotes = (send: QuotedSend) =>
        features.quotes ? withStagedQuotes(quoteSessionId, send, () => editorRef.current) : send

    const dictation = useComposerDictation({
        inputRef: editorRef,
        rootRef,
        enabled: features.dictation && !disabled,
    })

    const [modelOpen, setModelOpen] = useState(false)
    const [plusOpen, setPlusOpen] = useState(false)
    const [agentOpen, setAgentOpen] = useState(false)
    const modelShown = features.modelPicker && !!model && model.groups.length > 0
    // `/model` opens the model menu, so it goes when that menu does.
    const slashSections = useMemo(() => {
        if (!features.slash || !slashCommands?.length) return undefined
        if (modelShown) return slashCommands
        return slashCommands
            .map((section) => ({...section, items: section.items.filter((i) => i.key !== "model")}))
            .filter((section) => section.items.length > 0)
    }, [features.slash, modelShown, slashCommands])
    useEffect(() => {
        if (!modelMenuRef || !modelShown) return
        modelMenuRef.current = () => setModelOpen(true)
        return () => {
            modelMenuRef.current = null
        }
    }, [modelMenuRef, modelShown])

    // The quote note's Enter: send the whole message now, as Send would.
    const submitNowRef = useRef<() => boolean>(() => false)
    submitNowRef.current = () => {
        const editor = editorRef.current
        if (!editor || disabled || sendHeld) return false
        const markdown = editor.getMarkdown()
        if (!markdown.trim() && files.length === 0 && quotes.length === 0) return false
        if (withQuotes(onSubmit)(markdown) === false) return false
        editor.clear()
        return true
    }
    useEffect(() => {
        if (!features.quotes) return
        return registerQuoteSubmit(quoteSessionId, () => submitNowRef.current())
    }, [features.quotes, quoteSessionId])

    useEffect(() => {
        if (!streaming || !onStop || !stopShortcutEnabled) return
        const stopOnEscape = (event: KeyboardEvent) => {
            if (event.defaultPrevented || isOverlayOpen()) return
            if (event.key !== "Escape" || event.isComposing) return
            event.preventDefault()
            onStop()
        }
        document.addEventListener("keydown", stopOnEscape)
        return () => document.removeEventListener("keydown", stopOnEscape)
    }, [onStop, stopShortcutEnabled, streaming])

    const pickFiles = useCallback(() => fileInputRef.current?.click(), [])
    // A trigger must open a block or follow a space, or the field would not open its list.
    const typeTrigger = useCallback(
        (trigger: string) => {
            const editor = editorRef.current
            if (!editor) return
            const text = editor.getMarkdown()
            editor.focus()
            editor.insertText(text && !/\s$/.test(text) ? ` ${trigger}` : trigger)
        },
        [editorRef],
    )

    const uploadBlocked = !uploadsEnabled ? t("chat.chatComposer.attachComingSoon") : null
    const plusActions = {
        onUploadFiles: features.attachments ? pickFiles : undefined,
        onAddFolder: features.attachments ? () => folderInputRef.current?.click() : undefined,
        onMention: filePalette.spec ? () => typeTrigger("@") : undefined,
        onCommands: slashSections ? () => typeTrigger("/") : undefined,
        uploadBlockedReason: uploadBlocked,
    }

    // A quote or an open question says what to type, over the host's own placeholder.
    const resolvedPlaceholder =
        quotes.length > 0
            ? t("chat.chatComposer.placeholderQuoted")
            : waitingOnUser
              ? t("chat.chatComposer.placeholderWaiting")
              : (placeholder ??
                (agentName
                    ? t("chat.chatComposer.placeholderAgent", {agent: agentName})
                    : t("chat.chatComposer.placeholderDefault")))

    const shownError: ComposerErrorState | null =
        error ??
        (dictation.error ? {message: dictation.error, onDismiss: dictation.dismissError} : null)

    // The chip draws nothing until an agent is chosen, so neither does its row.
    const agentShown =
        features.agentChip &&
        !!agent &&
        agent.agents.some((option) => option.id === agent.currentId)

    const shellHeader = (
        <>
            {shownError ? (
                <ComposerError
                    message={shownError.message}
                    onDismiss={shownError.onDismiss}
                    onRetry={shownError.retry ? () => void submitNowRef.current() : undefined}
                    retryHeld={disabled || sendHeld}
                    retryHeldReason={sendHeldReason}
                />
            ) : null}
            {notice}
            {agentShown || header ? (
                // The design's top row: every chip, wrapped, 8px in from the edge.
                <div className="flex flex-wrap items-center gap-1 px-2 pt-2">
                    {agentShown ? (
                        <ComposerAgentChip
                            agent={agent}
                            anchorRef={rootRef}
                            compact={compact}
                            touch={touch}
                            onOpenChange={setAgentOpen}
                        />
                    ) : null}
                    {header}
                </div>
            ) : null}
            {features.quotes ? (
                <ComposerQuotes
                    quotes={quotes}
                    onRemove={(id) => removeQuote(quoteSessionId, id)}
                    onOpen={(id) => revealQuote(quoteSessionId, id)}
                />
            ) : null}
            {features.attachments ? (
                <ComposerAttachments
                    files={files}
                    rejections={rejections}
                    onRemove={removeFile}
                    onDismissRejection={dismissRejection}
                    onView={uploadsEnabled ? (onViewAttachment ?? viewStaged) : undefined}
                    onRetry={uploads.retry}
                    canRetry={uploads.canRetry}
                />
            ) : null}
        </>
    )

    const mic = dictation.supported ? (
        <MicButton
            keyTip={keyHints}
            disabled={disabled}
            label={t("chat.chatComposer.dictate")}
            onStart={dictation.start}
        />
    ) : null

    // Mod+U opens the file picker, as the `+` menu row says.
    const onShellKeyDown = (event: ReactKeyboardEvent) => {
        if (!features.attachments || !uploadsEnabled || disabled) return
        if (event.key.toLowerCase() !== "u" || !(event.metaKey || event.ctrlKey)) return
        event.preventDefault()
        pickFiles()
    }

    return (
        <Suspense fallback={fallback ?? null}>
            {filePalette.subscribers}
            {features.attachments ? (
                <>
                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept={acceptAttrFor(limits)}
                        onChange={(e) => {
                            const list = e.target.files
                            if (list?.length) addFiles(Array.from(list))
                            e.target.value = "" // the same file can be picked again after a remove
                        }}
                        className="hidden"
                    />
                    <input
                        // A directory picker: the attribute has no React prop.
                        ref={(el) => {
                            folderInputRef.current = el
                            el?.setAttribute("webkitdirectory", "")
                        }}
                        type="file"
                        multiple
                        onChange={(e) => {
                            const list = e.target.files
                            if (list?.length) addFiles(Array.from(list))
                            e.target.value = ""
                        }}
                        className="hidden"
                    />
                </>
            ) : null}
            <div ref={rootRef} className={cn("relative", className)} onKeyDown={onShellKeyDown}>
                <RichChatInput
                    ref={editorRef}
                    autoFocus={autoFocus}
                    dictating={dictation.recording}
                    maxHeightClassName={maxHeightClassName}
                    onSubmit={withQuotes(onSubmit)}
                    disabled={disabled}
                    active={plusOpen || modelOpen || agentOpen || dictation.recording}
                    hideSendButton={hideSendButton}
                    submitOnEnter={hasKeyboard}
                    placeholder={resolvedPlaceholder}
                    initialMarkdown={initialMarkdown}
                    slashCommands={slashSections}
                    filePalette={filePalette.spec}
                    onChange={onChange}
                    onBackspaceEmpty={agentShown ? agent.onRemove : undefined}
                    onPasteFile={
                        features.attachments
                            ? (pasted) => {
                                  if (!attachmentsBlocked?.()) addFiles(Array.from(pasted))
                              }
                            : undefined
                    }
                    // A quote carries a reply on its own, so Send and Enter send it with no text.
                    sendForceEnabled={files.length > 0 || quotes.length > 0}
                    sendDisabled={sendHeld}
                    sendDisabledReason={sendHeldReason}
                    sendLabel={
                        skipRequests > 0
                            ? t("chat.chatComposer.sendAndSkip", {count: skipRequests})
                            : undefined
                    }
                    sending={sending}
                    streaming={streaming}
                    stopping={stopping}
                    onStop={onStop}
                    busyActions={busyActions?.map((action) => ({
                        ...action,
                        onSubmit: withQuotes(action.onSubmit),
                    }))}
                    header={shellHeader}
                    prefix={
                        <ComposerPlusMenu
                            actions={plusActions}
                            anchorRef={rootRef}
                            compact={compact}
                            touch={touch}
                            keyHints={keyHints}
                            disabled={disabled}
                            onOpenChange={setPlusOpen}
                        />
                    }
                    beforeSend={
                        <>
                            {modelShown ? (
                                <ComposerModelMenu
                                    model={model}
                                    open={modelOpen}
                                    onOpenChange={setModelOpen}
                                    anchorRef={rootRef}
                                    compact={compact}
                                    touch={touch}
                                    disabled={disabled}
                                />
                            ) : null}
                            {mic}
                        </>
                    }
                    takeover={
                        dictation.recording ? (
                            <ComposerRecorder
                                startedAt={dictation.startedAt}
                                analyserRef={dictation.analyserRef}
                                compact={compact}
                                keyTips={keyHints}
                                onCancel={dictation.cancel}
                                onDone={dictation.done}
                            />
                        ) : undefined
                    }
                    trailing={trailing}
                />
            </div>
        </Suspense>
    )
}

function MicButton({
    keyTip,
    disabled,
    label,
    onStart,
}: {
    keyTip: boolean
    disabled?: boolean
    label: string
    onStart: () => void
}) {
    const button = (
        <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            onClick={onStart}
            aria-label={label}
            aria-keyshortcuts="Control+Alt"
            className="rounded-md text-muted-foreground"
        >
            <Microphone className="size-4" />
        </Button>
    )
    if (!keyTip) return button
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent>
                    <span className="flex items-center gap-1.5">
                        {label}
                        <Kbd>{pushToTalkLabel()}</Kbd>
                    </span>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
