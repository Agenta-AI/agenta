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
import {modifierKeyLabel} from "@agenta/shared/utils"
import {Kbd, KbdGroup} from "@agenta/ui/ui"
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
import {CommandPalettePlugin} from "./plugins/CommandPalettePlugin"
import {beginDictation, type DictationSession} from "./plugins/dictation"
import {EditableSyncPlugin} from "./plugins/EditableSyncPlugin"
import {EditorRefBridge} from "./plugins/EditorRefBridge"
import {FocusStatePlugin} from "./plugins/FocusStatePlugin"
import {LinkPastePlugin} from "./plugins/LinkPastePlugin"
import {SendButton} from "./plugins/SendButton"
import {SubmitPlugin} from "./plugins/SubmitPlugin"
import {SuggestionTabPlugin} from "./plugins/SuggestionTabPlugin"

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
}

export interface RichChatInputProps {
    /** Called with the message serialized to markdown on send (plain Enter or the send button). */
    onSubmit: SubmitHandler
    placeholder?: string
    /**
     * A message the person may want to send next. While the editor is empty it shows in the
     * placeholder's place with a quiet "Tab" word after it, and plain Tab types it in.
     */
    suggestion?: string
    /** Called after Tab typed the `suggestion` in. */
    onAcceptSuggestion?: () => void
    /** Disables editing entirely. For streaming chats prefer leaving editable + routing to a queue. */
    disabled?: boolean
    /** Speech is being dictated in. Locks editing for the duration so typing cannot interleave with
     * the incoming transcript and corrupt it. */
    dictating?: boolean
    /**
     * Shown in the hints' place while `dictating`. A ReactNode rather than an analyser, because
     * the audio belongs to whoever owns the microphone — this only knows the row is free.
     */
    dictationWave?: ReactNode
    autoFocus?: boolean
    className?: string
    /** Leading slot in the footer (e.g. an attach-files button). */
    prefix?: ReactNode
    /** Slot above the editor (e.g. a collapsible attachments panel). */
    header?: ReactNode
    /** Slot below the shortcut row (e.g. a queued-messages / stop-streaming row). */
    footer?: ReactNode
    /** Trailing slot in the toolbar row, right-aligned (e.g. custom submit actions). */
    trailing?: ReactNode
    /** Right-aligned in the toolbar row, just before Send (e.g. the composer's model button). */
    beforeSend?: ReactNode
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
    /** A stream is in flight — the send button becomes a Stop button. */
    /** The send is in flight; the button spins and refuses a second press. */
    sending?: boolean
    streaming?: boolean
    /** Disable the Stop control while its durable request is settling. */
    stopping?: boolean
    /** Request a durable stop (used while `streaming`). */
    onStop?: () => void
    /** Submit choices displayed beside Stop while `streaming` (for example Queue and Steer). */
    busyActions?: {label: string; onSubmit: SubmitHandler}[]
    /** Min-height class for the editor area (default `min-h-[62px]`). */
    minHeightClassName?: string
    /** How far the editor may grow before it scrolls itself. A surface with a page behind it
     * wants a lower ceiling than a chat dock, which has nothing under it to push. */
    maxHeightClassName?: string
    /** Visual density: `compact` (default, chat) or `comfortable` (hero-scale surfaces) —
     * pads the editor/footer without forking the component. */
    size?: "compact" | "comfortable"
    /** Font-size class for the editor text + placeholder (default `text-body`). */
    textSizeClassName?: string
    /**
     * The box's look. `canvas` is the builder layout design (a white card, radius 12, a quiet
     * shadow, a round dark Send); the default keeps the filled box every other surface uses.
     */
    surface?: ComposerSurface
    /** Hide just the Send/Newline shortcut hints (keep prefix + trailing). */
    hideShortcutHints?: boolean
    /** Whether plain Enter submits. Default true (chat); set false for description-style inputs. */
    submitOnEnter?: boolean
    /** Reports the current plain text on every edit (e.g. to detect the composer going empty). */
    onChange?: (text: string) => void
    /** Seed the editor once on mount (e.g. a restored per-session draft). Later changes ignored. */
    initialMarkdown?: string
    /**
     * Sections for the `/` command palette. Omitted → no palette, so the hosts that don't want one
     * are untouched. See `assets/slashCommands`.
     */
    slashCommands?: SlashCommandSection[]
    /**
     * The `@` file-mention palette. Built by the host (it needs drive data); omitted → no palette.
     * Independent of `slashCommands`, so a surface can have either, both, or neither.
     */
    filePalette?: PaletteSpec
}

// Static: RichText gives Cmd+B/I + block behavior, History gives undo/redo, list
// nodes back the markdown list shortcuts. Theme styles the formats.
const chatInputExtension = defineExtension({
    name: "@agenta/ui/rich-chat-input",
    namespace: "@agenta/ui/rich-chat-input",
    dependencies: [RichTextExtension, HistoryExtension],
    nodes: [ListNode, ListItemNode, CodeNode, CodeHighlightNode, LinkNode],
    theme: chatInputTheme,
})

/** The composer box's look; see `RichChatInputProps.surface`. */
export type ComposerSurface = "default" | "canvas"

export function ShortcutHint({keys, label}: {keys: string; label: string}) {
    return (
        <span className="flex items-center gap-1 whitespace-nowrap text-meta text-muted-foreground">
            <KbdGroup>
                {keys.split(" ").map((key) => (
                    <Kbd key={key} size="md">
                        {key}
                    </Kbd>
                ))}
            </KbdGroup>
            {label}
        </span>
    )
}

export const RichChatInput = forwardRef<RichChatInputHandle, RichChatInputProps>(
    function RichChatInput(
        {
            onSubmit,
            placeholder: placeholderProp,
            suggestion,
            onAcceptSuggestion,
            disabled = false,
            dictating = false,
            dictationWave,
            autoFocus = false,
            className,
            prefix,
            header,
            footer,
            trailing,
            beforeSend,
            onPasteFile,
            sendForceEnabled,
            sendDisabled,
            hideSendButton,
            sending,
            streaming,
            stopping,
            onStop,
            busyActions,
            minHeightClassName: minHeightProp,
            maxHeightClassName = "max-h-40",
            size = "compact",
            textSizeClassName: textSizeProp,
            surface = "default",
            hideShortcutHints = false,
            sendDisabledReason,
            submitOnEnter = true,
            onChange,
            initialMarkdown,
            slashCommands,
            filePalette,
        },
        ref,
    ) {
        const t = useT(uiChatInputCatalog)
        const placeholder = suggestion || (placeholderProp ?? t("ui.chatInput.typeMessage"))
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
        const [focused, setFocused] = useState(false)
        // Resolved after mount: SSR has no platform, and answering during render would mismatch on
        // hydration. `SubmitPlugin` accepts meta OR ctrl, so the binding matches the label on both.
        const [modKey, setModKey] = useState("⌘")

        useEffect(() => setModKey(modifierKeyLabel()), [])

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
            }),
            [],
        )

        const comfortable = size === "comfortable"
        const canvas = surface === "canvas"
        // The canvas box: 14 px text on a 22 px line (15 / 20 in a 24 px row on a phone) and a
        // 12 px inset over a one-line editor; the toolbar sits 12 px under it (S03, M01).
        const minHeightClassName = minHeightProp ?? (canvas ? "min-h-[34px]" : "min-h-[62px]")
        // The kit field size, on touch too (TOUCH-01).
        const textSizeClassName = textSizeProp ?? "text-field-md"
        // The default box keeps its relaxed leading under any size a host passes.
        const leading = canvas ? "" : "leading-relaxed"
        const editorPad = comfortable
            ? "px-5 py-4"
            : canvas
              ? "pb-0 pl-3.5 pr-3 pt-3 max-md:pr-2"
              : "px-3 py-2.5"
        const hintsVisible = focused && !dictating

        return (
            <LexicalExtensionComposer extension={chatInputExtension} contentEditable={null}>
                <div
                    ref={boxRef}
                    className={clsx(
                        // Single rounded border around the whole composer; overflow-hidden clips the
                        // editor + toolbar to the rounded corners. The toolbar has no divider of its
                        // own, so the bottom edge reads as one border, not two.
                        // Filled, not transparent: an outlined box reads as an outline, where a fill reads as
                        // somewhere to type. A FILL token rather than an opaque surface — it lifts off the
                        // page in dark and settles into it in light, where "elevated" is the page colour.
                        "relative flex flex-col overflow-hidden border border-solid border-border transition-colors",
                        canvas
                            ? // A card (radius-lg, as the banner above it) with the shared field focus ring. A size container:
                              // the key hints give way in a narrow box (the builder panel).
                              "@container/composer rounded-lg bg-background focus-ring-field"
                            : // Focus is the shared field ring (FORM-02).
                              "rounded-lg bg-secondary focus-ring-field",
                        disabled && "opacity-60",
                        className,
                    )}
                    // A tap anywhere on the card that is not a control types into it (M01): the
                    // editor is one line of a 94 px card on a phone.
                    onClick={(e) => {
                        if (!canvas || disabled) return
                        // React bubbles clicks from portals (the mic's mode menu) through here.
                        if (!e.currentTarget.contains(e.target as Node)) return
                        const target = e.target as HTMLElement
                        if (target.closest("button, a, input, [contenteditable], [role=button]"))
                            return
                        editorRef.current?.focus()
                    }}
                    onPaste={(e) => {
                        const files = e.clipboardData?.files
                        // Take over the paste when it carries files so the editor doesn't also
                        // insert a sibling text/html payload from the same clipboard.
                        if (files && files.length > 0) {
                            e.preventDefault()
                            onPasteFile?.(files)
                        }
                    }}
                >
                    {header}

                    <div
                        className="overflow-hidden transition-[height] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none"
                        style={editorHeight === null ? undefined : {height: editorHeight}}
                    >
                        <div ref={setEditorBox} className="relative">
                            <ContentEditable
                                aria-label={t("ui.chatInput.chatMessage")}
                                aria-placeholder={placeholder}
                                className={clsx(
                                    "overflow-y-auto break-words text-foreground outline-none",
                                    leading,
                                    maxHeightClassName,
                                    editorPad,
                                    textSizeClassName,
                                    minHeightClassName,
                                )}
                                placeholder={
                                    // Mirrors the editor's own box exactly — same padding, same
                                    // leading. A different line-height sits the placeholder off the
                                    // caret's baseline by a couple of pixels.
                                    <div
                                        className={clsx(
                                            "pointer-events-none absolute inset-0 select-none break-words text-muted-foreground",
                                            leading,
                                            // The canvas editor is one line high: a long hint
                                            // ends in "…" rather than spilling under the toolbar.
                                            canvas && "truncate",
                                            editorPad,
                                            textSizeClassName,
                                        )}
                                    >
                                        {suggestion ? (
                                            <span className="flex min-w-0 items-baseline gap-2">
                                                <span className="min-w-0 truncate">
                                                    {suggestion}
                                                </span>
                                                {/* A quiet word, not a key cap: it names the key. */}
                                                <span className="shrink-0 text-meta">
                                                    {t("ui.chatInput.tabKey")}
                                                </span>
                                            </span>
                                        ) : (
                                            placeholder
                                        )}
                                    </div>
                                }
                            />
                        </div>
                    </div>

                    <div
                        className={clsx(
                            "flex items-center gap-2",
                            comfortable
                                ? "px-4 pb-3 pt-1.5"
                                : canvas
                                  ? // The kit button sizes on every window (SIZE-02); 8px on both sides and the
                                    // bottom, so the first icon lines up under the text.
                                    "px-2 pb-2 pt-3 max-md:px-1.5 max-md:pb-1.5 max-md:pt-1.5"
                                  : "px-2 py-1.5",
                        )}
                    >
                        {prefix}
                        {/* The hints are UNMOUNTED for this, not just faded: kept mounted they
                            still hold their width, and the wave was left drawing in whatever was
                            left over instead of across the row. */}
                        {dictating && dictationWave ? (
                            <div className="flex min-w-0 flex-1 items-center px-2">
                                {dictationWave}
                            </div>
                        ) : null}
                        {hideShortcutHints || (dictating && dictationWave) ? null : (
                            // The format hints are a focus-only aid: kept mounted (so their space
                            // never reflows the row) and faded in when the editor takes focus.
                            // Dictation hides them the same way — editing is locked while speech
                            // comes in, so every shortcut they advertise is inert.
                            <div
                                className={clsx(
                                    // Below md: phones have no Enter/Cmd chords worth advertising.
                                    "flex items-center gap-2.5 transition-[opacity,transform] duration-200 ease-out max-md:hidden",
                                    // The canvas row stays one line. In a narrow box (the builder
                                    // panel, P1b) the hints give way so the model name keeps its
                                    // room: they hold their width even while faded out.
                                    canvas ? "shrink-0 @max-[520px]/composer:hidden" : "flex-wrap",
                                    hintsVisible
                                        ? "translate-y-0 opacity-100"
                                        : "pointer-events-none translate-y-0.5 opacity-0",
                                )}
                                aria-hidden={!hintsVisible}
                            >
                                {/* Bold/Italic still work (Cmd/Ctrl+B/I) — they just no longer
                                    advertise themselves; the send/newline pair is the only pair
                                    you need told to you. */}
                                {prefix ? (
                                    <span aria-hidden className="h-4 w-px bg-border/60" />
                                ) : null}
                                <ShortcutHint keys="↵" label={t("ui.chatInput.send")} />
                                <ShortcutHint
                                    keys={`${modKey} ↵`}
                                    label={t("ui.chatInput.newline")}
                                />
                            </div>
                        )}
                        <div className="ml-auto flex min-w-0 items-center gap-2">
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
                                    surface={surface}
                                />
                            )}
                            {trailing}
                        </div>
                    </div>

                    {footer ? <div className="px-2 pb-1.5">{footer}</div> : null}

                    {autoFocus ? <AutoFocusPlugin /> : null}
                    <EditorRefBridge editorRef={editorRef} />
                    <EditableSyncPlugin editable={!disabled && !dictating} />
                    <ListPlugin />
                    {/* Tab / Shift+Tab indents + outdents list items (nesting). */}
                    <TabIndentationPlugin />
                    {/* Registers Tab above the indent plugin: an empty editor takes the suggestion. */}
                    {suggestion ? (
                        <SuggestionTabPlugin
                            suggestion={suggestion}
                            onAccept={onAcceptSuggestion}
                        />
                    ) : null}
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
                    <FocusStatePlugin onFocusChange={setFocused} />
                    {onChange ? <CharacterCountPlugin onTextChange={onChange} /> : null}
                    {/* Registers Enter above SubmitPlugin, so it must mount after it. */}
                    {palettes.length ? (
                        <CommandPalettePlugin
                            palettes={palettes}
                            anchorRef={boxRef}
                            disabled={disabled || dictating}
                        />
                    ) : null}
                </div>
            </LexicalExtensionComposer>
        )
    },
)
RichChatInput.displayName = "RichChatInput"
