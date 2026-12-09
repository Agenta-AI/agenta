import {
    forwardRef,
    type ReactNode,
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react"

import {useT} from "@agenta/i18n"
import uiChatInputCatalog from "@agenta/i18n/catalogs/ui.chatInput"
import {useIsCompactWindow, useIsTouch} from "@agenta/ui/hooks"
import {CodeHighlightNode, CodeNode} from "@lexical/code"
import {HistoryExtension} from "@lexical/history"
import {LinkNode} from "@lexical/link"
import {ListItemNode, ListNode} from "@lexical/list"
import {$convertFromMarkdownString, $convertToMarkdownString} from "@lexical/markdown"
import {AutoFocusPlugin} from "@lexical/react/LexicalAutoFocusPlugin"
import {ClickableLinkPlugin} from "@lexical/react/LexicalClickableLinkPlugin"
import {ContentEditable} from "@lexical/react/LexicalContentEditable"
import {LexicalExtensionComposer} from "@lexical/react/LexicalExtensionComposer"
import {LinkPlugin} from "@lexical/react/LexicalLinkPlugin"
import {ListPlugin} from "@lexical/react/LexicalListPlugin"
import {MarkdownShortcutPlugin} from "@lexical/react/LexicalMarkdownShortcutPlugin"
import {TabIndentationPlugin} from "@lexical/react/LexicalTabIndentationPlugin"
import {RichTextExtension} from "@lexical/rich-text"
import clsx from "clsx"
import {
    $createParagraphNode,
    $getRoot,
    $getSelection,
    $isRangeSelection,
    defineExtension,
    type LexicalEditor,
} from "lexical"

import type {PaletteSpec} from "./assets/palette"
import type {SlashCommandSection} from "./assets/slashCommands"
import {slashPaletteSpec} from "./assets/slashPalette"
import type {SubmitHandler} from "./assets/submit"
import {chatInputTheme} from "./assets/theme"
import {CHAT_TRANSFORMERS} from "./assets/transformers"
import {CharacterCountPlugin} from "./plugins/CharacterCountPlugin"
import {CodeFencePlugin} from "./plugins/CodeFencePlugin"
import {MentionChipNode} from "./nodes/MentionChipNode"
import {BackspacePlugin} from "./plugins/BackspacePlugin"
import {CommandPalettePlugin} from "./plugins/CommandPalettePlugin"
import {beginDictation, type DictationSession} from "./plugins/dictation"
import {EditableSyncPlugin} from "./plugins/EditableSyncPlugin"
import {EditorRefBridge} from "./plugins/EditorRefBridge"
import {LinkPastePlugin} from "./plugins/LinkPastePlugin"
import {SendButton} from "./plugins/SendButton"
import {SubmitPlugin} from "./plugins/SubmitPlugin"

/** Imperative handle for prefill / clear / focus (e.g. rewind-to-edit). */
export interface RichChatInputHandle {
    focus: () => void
    /** Drop focus before handing the keyboard to an overlay — see `blur` in the implementation. */
    blur: () => void
    clear: () => void
    /**
     * Type text at the caret, leaving the rest of the message alone. `setMarkdown` REPLACES the
     * document, which would discard whatever the user had already written.
     */
    insertText: (text: string) => void
    /**
     * Replace the document. Resolves once the editor has COMMITTED the write: Lexical schedules an
     * update rather than applying one, so a `getMarkdown` in the calling tick still reads the old
     * document. A caller that must know the text arrived (a refused send put back) awaits this.
     */
    setMarkdown: (markdown: string) => Promise<void>
    /** Read the current content as markdown without submitting (e.g. non-Enter actions). */
    getMarkdown: () => string
    /** Open a dictation session at the end of the document (see `plugins/dictation`). */
    beginDictation: () => void
    /** Push the recogniser's committed text and its provisional tail into that session. */
    updateDictation: (finalText: string, interimText: string) => void
    /** Settle the session — provisional words are kept, styled as normal text. */
    endDictation: () => void
    /** Drop the session's words (the recorder's Cancel). */
    cancelDictation: () => void
}

export interface RichChatInputProps {
    /** Called with the message serialized to markdown on send (plain Enter or the send button). */
    onSubmit: SubmitHandler
    placeholder?: string
    /** Disables editing entirely. For streaming chats prefer leaving editable + routing to a queue. */
    disabled?: boolean
    /** Speech is being dictated in: editing locks so typing cannot interleave with the transcript. */
    dictating?: boolean
    autoFocus?: boolean
    className?: string
    /** Above the field: the agent chip, quotes, files, the error banner. */
    header?: ReactNode
    /** Leading in the bar (the `+` button). */
    prefix?: ReactNode
    /** Right-aligned in the bar, just before Send (the model button, the mic). */
    beforeSend?: ReactNode
    /** After Send. */
    trailing?: ReactNode
    /** Replaces the whole bar (the dictation recorder). */
    takeover?: ReactNode
    /** Below the bar (queued messages). */
    footer?: ReactNode
    /** The red edge of a failed send or a denied microphone. */
    error?: boolean
    /** A menu the composer opened is open, or it is dictating: the shell keeps its focus edge. */
    active?: boolean
    /** Files pasted into the editor (clipboard images/files). */
    onPasteFile?: (files: FileList) => void
    /** Something besides the text is sendable (e.g. attachments): Send and Enter send "". */
    sendForceEnabled?: boolean
    /** Disable submit without locking the editor (e.g. an attachment upload failed). */
    sendDisabled?: boolean
    /** Explain why submit is disabled without locking the editor. */
    sendDisabledReason?: ReactNode
    /** Hide the built-in send button (keyboard-only). */
    hideSendButton?: boolean
    /** The send is in flight; the button spins and refuses a second press. */
    sending?: boolean
    /** A stream is in flight — the send button becomes a Stop button. */
    streaming?: boolean
    /** Disable the Stop control while its durable request is settling. */
    stopping?: boolean
    /** Request a durable stop (used while `streaming`). */
    onStop?: () => void
    /** Submit choices displayed beside Stop while `streaming` (for example Queue and Steer). */
    busyActions?: {label: string; onSubmit: SubmitHandler}[]
    /** How far the editor may grow before it scrolls itself. */
    maxHeightClassName?: string
    /** Whether plain Enter submits. Default true (chat); set false for description-style inputs. */
    submitOnEnter?: boolean
    /** Reports the current plain text on every edit (e.g. to detect the composer going empty). */
    onChange?: (text: string) => void
    /** Seed the editor once on mount (e.g. a restored per-session draft). Later changes ignored. */
    initialMarkdown?: string
    /** Sections for the `/` palette. Omitted → no `/` palette. */
    slashCommands?: SlashCommandSection[]
    /** The `@` file palette, built by the host. Omitted → no `@` palette. */
    filePalette?: PaletteSpec
    /** Backspace in an empty field (the Builder removes its agent). */
    onBackspaceEmpty?: () => void
}

// Static: RichText gives Cmd+B/I + block behavior, History gives undo/redo, list
// nodes back the markdown list shortcuts. Theme styles the formats.
const chatInputExtension = defineExtension({
    name: "@agenta/ui/rich-chat-input",
    namespace: "@agenta/ui/rich-chat-input",
    dependencies: [RichTextExtension, HistoryExtension],
    nodes: [ListNode, ListItemNode, CodeNode, CodeHighlightNode, LinkNode, MentionChipNode],
    theme: chatInputTheme,
})

export const RichChatInput = forwardRef<RichChatInputHandle, RichChatInputProps>(
    function RichChatInput(
        {
            onSubmit,
            placeholder: placeholderProp,
            disabled = false,
            dictating = false,
            autoFocus = false,
            className,
            header,
            prefix,
            beforeSend,
            trailing,
            takeover,
            footer,
            error,
            active,
            onPasteFile,
            sendForceEnabled,
            sendDisabled,
            hideSendButton,
            sending,
            streaming,
            stopping,
            onStop,
            busyActions,
            maxHeightClassName = "max-h-40",
            sendDisabledReason,
            submitOnEnter = true,
            onChange,
            initialMarkdown,
            slashCommands,
            filePalette,
            onBackspaceEmpty,
        },
        ref,
    ) {
        const t = useT(uiChatInputCatalog)
        const placeholder = placeholderProp ?? t("ui.chatInput.typeMessage")
        const editorRef = useRef<LexicalEditor | null>(null)
        const dictationRef = useRef<DictationSession | null>(null)
        // The palettes span this box and float above it.
        const boxRef = useRef<HTMLDivElement | null>(null)
        // The editor's own height, mirrored onto a clip box so a new or removed line eases in.
        // Keyed by node: the editor box can remount, and a stale one reads 0.
        const [editorBox, setEditorBox] = useState<HTMLDivElement | null>(null)
        const [editorHeight, setEditorHeight] = useState<number | null>(null)
        useLayoutEffect(() => {
            if (!editorBox || typeof ResizeObserver === "undefined") return
            const observer = new ResizeObserver(() =>
                setEditorHeight(editorBox.offsetHeight || null),
            )
            observer.observe(editorBox)
            return () => observer.disconnect()
        }, [editorBox])
        const touch = useIsTouch()
        const compact = useIsCompactWindow()
        // Key hints and key tooltips need a pointer and the room: not on touch or a compact window.
        const keyHints = !touch && !compact

        // One plugin owns every trigger — see `CommandPalettePlugin` for why two would collide.
        const palettes = useMemo(() => {
            const specs: PaletteSpec[] = []
            if (slashCommands?.length) specs.push(slashPaletteSpec(slashCommands))
            if (filePalette) specs.push(filePalette)
            return specs
        }, [slashCommands, filePalette])

        // A send empties the editor, so the session must go with it: the recogniser flushes a last
        // final result on its way out, which would otherwise rebuild its nodes in the empty box.
        const handleSubmit = useCallback(
            (markdown: string) => {
                dictationRef.current = null
                return onSubmit(markdown)
            },
            [onSubmit],
        )

        // Seed once at mount. EditorRefBridge (a child) binds the editor in its own effect,
        // which runs before this one, so the ref is live here. Mount-only by design — the
        // ref freezes the first value so a re-render can't re-apply it over user edits.
        const initialMarkdownRef = useRef(initialMarkdown)
        useEffect(() => {
            const md = initialMarkdownRef.current
            if (!md?.trim()) return
            editorRef.current?.update(() => {
                $convertFromMarkdownString(md, CHAT_TRANSFORMERS)
                $getRoot().selectEnd()
            })
        }, [])

        useImperativeHandle(
            ref,
            () => ({
                // A focused editor re-asserts its selection on the next reconcile, which reads as
                // focus theft to an overlay that just autofocused itself (it dismisses).
                blur: () => editorRef.current?.blur(),
                focus: () => editorRef.current?.focus(),
                clear: () => {
                    // Same reason as a send: an emptied editor cannot host a live session.
                    dictationRef.current = null
                    editorRef.current?.update(() => {
                        const root = $getRoot()
                        root.clear()
                        root.append($createParagraphNode())
                    })
                },
                insertText: (text: string) => {
                    const editor = editorRef.current
                    if (!editor) return
                    // Focus first: the caller may have blurred us to hand an overlay the keyboard,
                    // and an insert with no range selection would land nowhere.
                    editor.focus()
                    editor.update(() => {
                        const selection = $getSelection()
                        if ($isRangeSelection(selection)) {
                            selection.insertText(text)
                            return
                        }
                        $getRoot().selectEnd()
                        const restored = $getSelection()
                        if ($isRangeSelection(restored)) restored.insertText(text)
                    })
                },
                setMarkdown: (markdown: string) =>
                    new Promise<void>((resolve) => {
                        const editor = editorRef.current
                        if (!editor) return resolve()
                        editor.update(
                            () => {
                                $convertFromMarkdownString(markdown, CHAT_TRANSFORMERS)
                                $getRoot().selectEnd()
                            },
                            // Fires after the update is committed and reconciled — the editor's own
                            // acknowledgement that the document now holds this text.
                            {onUpdate: resolve},
                        )
                    }),
                getMarkdown: () =>
                    editorRef.current
                        ?.getEditorState()
                        .read(() => $convertToMarkdownString(CHAT_TRANSFORMERS)) ?? "",
                beginDictation: () => {
                    const editor = editorRef.current
                    if (!editor) return
                    // Settle any session still open (a re-press while the last one is closing) so
                    // its words stay put instead of being orphaned at interim opacity.
                    dictationRef.current?.end()
                    dictationRef.current = beginDictation(editor)
                },
                updateDictation: (finalText: string, interimText: string) =>
                    dictationRef.current?.update(finalText, interimText),
                endDictation: () => {
                    dictationRef.current?.end()
                    dictationRef.current = null
                },
                cancelDictation: () => {
                    dictationRef.current?.cancel()
                    dictationRef.current = null
                },
            }),
            [],
        )

        // 14px on a 20px line; 12px over the line, 14px before it, the bar 12px under it.
        const editorPad = "pb-0 pl-3.5 pr-3 pt-3"
        const editorText = "text-body leading-5"

        return (
            <LexicalExtensionComposer extension={chatInputExtension} contentEditable={null}>
                <div
                    ref={boxRef}
                    data-error={error || undefined}
                    data-active={active || undefined}
                    className={clsx(
                        "ag-composer-shell relative flex flex-col overflow-hidden rounded-lg bg-background",
                        disabled && "opacity-60",
                        className,
                    )}
                    // A tap on the shell that is not a control types into it.
                    onClick={(e) => {
                        if (disabled) return
                        // React bubbles clicks from portals (menus) through here.
                        if (!e.currentTarget.contains(e.target as Node)) return
                        const target = e.target as HTMLElement
                        if (target.closest("button, a, input, [contenteditable], [role=button]"))
                            return
                        editorRef.current?.focus()
                    }}
                    onPaste={(e) => {
                        const files = e.clipboardData?.files
                        // Take over a paste that carries files, so the editor does not also insert its text.
                        if (files && files.length > 0) {
                            e.preventDefault()
                            onPasteFile?.(files)
                        }
                    }}
                >
                    {header}

                    <div
                        className="overflow-hidden transition-[height] duration-base ease-in-out motion-reduce:transition-none"
                        style={editorHeight === null ? undefined : {height: editorHeight}}
                    >
                        <div ref={setEditorBox} className="relative">
                            <ContentEditable
                                aria-label={t("ui.chatInput.chatMessage")}
                                aria-placeholder={placeholder}
                                className={clsx(
                                    "min-h-8.5 overflow-y-auto break-words text-foreground outline-none",
                                    maxHeightClassName,
                                    editorPad,
                                    editorText,
                                )}
                                placeholder={
                                    // Same padding and leading as the editor, so it sits on the caret's baseline.
                                    <div
                                        className={clsx(
                                            "pointer-events-none absolute inset-0 select-none truncate text-muted-foreground",
                                            editorPad,
                                            editorText,
                                        )}
                                    >
                                        {placeholder}
                                    </div>
                                }
                            />
                        </div>
                    </div>

                    {takeover ? (
                        <div className="ag-enter flex items-center gap-2 px-2 pb-2 pt-3">
                            {takeover}
                        </div>
                    ) : (
                        <div className="flex items-center gap-2 px-2 pb-2 pt-3">
                            {prefix}
                            <div className="ml-auto flex min-w-0 items-center gap-1">
                                {beforeSend}
                                {hideSendButton ? null : (
                                    <SendButton
                                        onSubmit={handleSubmit}
                                        forceEnabled={sendForceEnabled}
                                        disabled={disabled || sendDisabled}
                                        disabledReason={sendDisabledReason}
                                        sending={sending}
                                        streaming={streaming}
                                        onStop={onStop}
                                        stopping={stopping}
                                        busyActions={busyActions}
                                        keyTip={keyHints}
                                    />
                                )}
                                {trailing}
                            </div>
                        </div>
                    )}

                    {footer ? <div className="px-2 pb-2">{footer}</div> : null}

                    {autoFocus ? <AutoFocusPlugin /> : null}
                    <EditorRefBridge editorRef={editorRef} />
                    <EditableSyncPlugin editable={!disabled && !dictating} />
                    <ListPlugin />
                    {/* Tab / Shift+Tab indents + outdents list items (nesting). */}
                    <TabIndentationPlugin />
                    {/* Link node behavior + the TOGGLE_LINK_COMMAND the paste plugin dispatches.
                        ClickableLinkPlugin opens a clicked link in a new tab (newTab defaults true);
                        it still lets you drag-select link text to edit it. */}
                    <LinkPlugin />
                    <ClickableLinkPlugin newTab />
                    <LinkPastePlugin />
                    <MarkdownShortcutPlugin transformers={CHAT_TRANSFORMERS} />
                    {/* Enter on a lone ``` fence opener → code block (runs before SubmitPlugin). */}
                    <CodeFencePlugin />
                    {submitOnEnter ? (
                        <SubmitPlugin
                            onSubmit={handleSubmit}
                            disabled={sendDisabled}
                            forceEnabled={sendForceEnabled}
                        />
                    ) : null}
                    <BackspacePlugin onBackspaceEmpty={onBackspaceEmpty} />
                    {onChange ? <CharacterCountPlugin onTextChange={onChange} /> : null}
                    {/* Registers Enter above SubmitPlugin, so it must mount after it. */}
                    {palettes.length ? (
                        <CommandPalettePlugin
                            palettes={palettes}
                            anchorRef={boxRef}
                            disabled={disabled || dictating}
                            touch={touch}
                            compact={compact}
                        />
                    ) : null}
                </div>
            </LexicalExtensionComposer>
        )
    },
)
RichChatInput.displayName = "RichChatInput"
