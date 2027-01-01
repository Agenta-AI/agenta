/**
 * A Markdown document editor (AGENTS.md, SKILL.md, a drive file): the shared Lexical editor in
 * rich-text mode under one formatting bar. These are documents, so prompt variables are off.
 *
 * It seeds from `value` and takes a `value` that changes from outside, and leaves the caret alone
 * while the person types.
 */
import {
    type DragEvent,
    type MouseEvent,
    type ReactNode,
    type RefObject,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react"

import {
    EditorProvider,
    MarkdownToolbar,
    SET_MARKDOWN_VIEW,
    TabLeavesPlugin,
    useLexicalComposerContext,
} from "@agenta/editor/editor"
import {SharedEditor} from "@agenta/editor/shared-editor"
import {useT} from "@agenta/i18n"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {UploadSimpleIcon} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/styles"
import {registerCodeHighlighting} from "@lexical/code"
import {$isLinkNode} from "@lexical/link"
import {$findMatchingParent} from "@lexical/utils"
import {$getNearestNodeFromDOMNode, $getRoot} from "lexical"
import {createPortal} from "react-dom"

import {CodeBlockLanguageMenu} from "./CodeBlockLanguageMenu"

// Pure drop predicates — no component state, so they live at module scope (stable identity, no
// need to thread them through the drag/drop callback deps).
const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files")
// By type as well as name: `AGENTS` and `notes.yaml` are text too.
const isTextFile = (file: File) =>
    /\.(md|markdown|mdx|txt|json)$/i.test(file.name) ||
    file.type.startsWith("text/") ||
    file.type === "application/json" ||
    file.type === ""

type MarkdownView = "source" | "rendered"

export interface MarkdownEditorProps {
    /** What the text is ("Instructions"): the name of the field, and of the read-only text. */
    "aria-label": string
    value: string
    onChange: (next: string) => void
    /** `onChange` on every edit, not 300ms after the last: for a host that saves on its own. */
    immediate?: boolean
    placeholder?: string
    /** Read only: the bar stays in place, off. */
    disabled?: boolean
    /** Focus the editor on mount, for a view whose only task is this document. */
    autoFocus?: boolean
    /**
     * For a form with controls around the editor. Tab leaves it, except in a list, a code block or
     * a table (there, Escape then Tab), and a code block has its language on its first line.
     */
    inForm?: boolean
    view: MarkdownView
    /** Portal the bar into a host-owned element instead of its own row (null: not mounted yet). */
    toolbarContainer?: HTMLElement | null
    /** "end": the tools sit at the end of the host's row. */
    toolbarAlign?: "start" | "end"
    /** The bar folds no tool in a narrow host. */
    toolbarEveryTool?: boolean
    /** Shown while the editor loads, in place of the bar and the text. */
    loadingSkeleton?: ReactNode
    /** Fires once the Lexical editor has taken the requested view (the first paint may precede it). */
    onViewApplied?: () => void
    /** Fill the height of a flex column parent (`min-h-0`): the bar stays, the text scrolls. */
    grow?: boolean
    /** A click on a link in the rich view, with the URL AS WRITTEN (Lexical's anchor carries a
     * normalised one: `notes.md` renders as `https://notes.md`). Return true to take the click;
     * otherwise Lexical opens the link in a new tab. */
    onLinkClick?: (url: string, event: globalThis.MouseEvent) => boolean
}

/**
 * Dispatches `SET_MARKDOWN_VIEW` whenever the desired view changes so the Lexical editor swaps
 * between rich-text and markdown-source. Mirrors the chat editor's synchronizer: a layout effect
 * handles updates, and a post-paint `requestAnimationFrame` re-dispatch covers the initial-mount
 * race where this effect can fire before the descendant MarkdownPlugin registers the command.
 */
function MarkdownViewSync({enabled, onApplied}: {enabled: boolean; onApplied?: () => void}) {
    const [editor] = useLexicalComposerContext()

    useLayoutEffect(() => {
        if (editor.dispatchCommand(SET_MARKDOWN_VIEW, enabled)) onApplied?.()
    }, [editor, enabled, onApplied])

    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            if (editor.dispatchCommand(SET_MARKDOWN_VIEW, enabled)) onApplied?.()
        })
        return () => cancelAnimationFrame(frame)
    }, [editor, enabled, onApplied])

    return null
}

/**
 * Hands a link click to the host with the link node's own URL. Capture phase on the editor root, so
 * it runs before the clickable-link plugin's bubble listener there and can stop it.
 */
function LinkClickSync({
    onLinkClick,
}: {
    onLinkClick: NonNullable<MarkdownEditorProps["onLinkClick"]>
}) {
    const [editor] = useLexicalComposerContext()
    useEffect(() => {
        const onClick = (event: globalThis.MouseEvent) => {
            const target = event.target
            if (!(target instanceof Node)) return
            const url = editor.read(() => {
                const node = $getNearestNodeFromDOMNode(target)
                const link = node ? $findMatchingParent(node, $isLinkNode) : null
                return link ? link.getURL() : null
            })
            if (url == null || !onLinkClick(url, event)) return
            event.preventDefault()
            event.stopImmediatePropagation()
        }
        let current: HTMLElement | null = null
        const unregister = editor.registerRootListener((root) => {
            current?.removeEventListener("click", onClick, true)
            current = root
            root?.addEventListener("click", onClick, true)
        })
        return () => {
            unregister()
            current?.removeEventListener("click", onClick, true)
        }
    }, [editor, onLinkClick])
    return null
}

/**
 * Enables Prism syntax highlighting for code blocks in the rich view. The shared editor registers
 * the CodeNode/CodeHighlightNode types but never turns on the highlighter, so fenced blocks render
 * as plain monospace until this runs. The token colors come from the `editor-token*` theme classes.
 */
function CodeHighlightSync() {
    const [editor] = useLexicalComposerContext()
    useEffect(() => registerCodeHighlighting(editor), [editor])
    return null
}

/**
 * Focuses the editor once on mount with the caret at the document start, then pins the scroll
 * region to the top. Not Lexical's AutoFocusPlugin: that keeps whatever selection the markdown
 * import left behind, which put the caret (and the scroll) mid-document.
 */
function FocusStartOnMount({
    hasContent,
    scrollRef,
}: {
    hasContent: boolean
    scrollRef: RefObject<HTMLDivElement | null>
}) {
    const [editor] = useLexicalComposerContext()

    useEffect(() => {
        let frame = 0
        let attempts = 0
        const tick = () => {
            const ready =
                editor.getRootElement() !== null &&
                (!hasContent ||
                    editor.getEditorState().read(() => $getRoot().getChildrenSize() > 0))
            // The content editable and the import both land a frame or two after mount.
            if (!ready && attempts++ < 60) {
                frame = requestAnimationFrame(tick)
                return
            }
            editor.update(() => $getRoot().selectStart(), {tag: "skip-scroll-into-view"})
            // Lexical sets the selection only; the field itself must have the focus too.
            editor.focus(() => editor.getRootElement()?.focus({preventScroll: true}), {
                defaultSelection: "rootStart",
            })
            frame = requestAnimationFrame(() => scrollRef.current?.scrollTo({top: 0}))
        }
        frame = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(frame)
        // Mount-only: re-running on a value edit would yank the caret back to the top.
    }, [editor])

    return null
}

export function MarkdownEditor({
    "aria-label": ariaLabel,
    value,
    onChange,
    immediate = false,
    placeholder,
    disabled,
    autoFocus = false,
    inForm = false,
    view,
    toolbarContainer,
    toolbarAlign,
    toolbarEveryTool,
    loadingSkeleton,
    onViewApplied,
    grow = false,
    onLinkClick,
}: MarkdownEditorProps) {
    const t = useT(schemaControlsCatalog)
    // Stable id shared by the provider and the editor so they target one composer. Colons from
    // useId() are dropped to keep it id/atom-key safe.
    const reactId = useId()
    const editorId = `md${reactId.replace(/:/g, "")}`

    const [text, setText] = useState(value ?? "")
    const lastExternal = useRef(value ?? "")
    const scrollRef = useRef<HTMLDivElement>(null)
    const markdownView = view === "source"

    // Re-seed only when the value changes from outside (not on our own edits), so an upload that
    // sets the body flows in without fighting the cursor during typing.
    useEffect(() => {
        const next = value ?? ""
        if (next !== lastExternal.current) {
            lastExternal.current = next
            setText(next)
        }
    }, [value])

    // Stable, so the memoized drop handler never holds a stale `onChange`.
    const handleChange = useCallback(
        (next: string) => {
            setText(next)
            lastExternal.current = next
            onChange(next)
        },
        [onChange],
    )

    // Markdown-file drop: dropping a Markdown, text or JSON file onto the editor
    // replaces its content with the file's text. We intercept in the capture phase and only for
    // file drags, so Lexical's own internal text drag/drop keeps working.
    const [dragOver, setDragOver] = useState(false)
    const dropEnabled = !disabled

    const handleDragOver = useCallback(
        (e: DragEvent) => {
            if (!dropEnabled || !isFileDrag(e)) return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = "copy"
            setDragOver(true)
        },
        [dropEnabled],
    )

    const handleDragLeave = useCallback((e: DragEvent) => {
        // Ignore leaves into child nodes; only clear when the pointer exits the wrapper.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setDragOver(false)
    }, [])

    const handleDrop = useCallback(
        (e: DragEvent) => {
            if (!dropEnabled || !isFileDrag(e)) return
            e.preventDefault()
            e.stopPropagation()
            setDragOver(false)
            const file = Array.from(e.dataTransfer.files).find(isTextFile)
            if (!file) return
            void file.text().then((content) => handleChange(content))
        },
        [dropEnabled, handleChange],
    )

    const tools = (
        <MarkdownToolbar
            disabled={Boolean(disabled) || markdownView}
            align={toolbarAlign}
            everyTool={toolbarEveryTool}
        />
    )
    const toolbar =
        toolbarContainer === undefined ? (
            // The style button's own inset puts its label on the text's edge.
            <div className="flex shrink-0 items-center border-0 border-b border-solid border-border-muted px-1.5 pb-1 pt-2">
                {tools}
            </div>
        ) : toolbarContainer ? (
            createPortal(tools, toolbarContainer)
        ) : null

    // The contenteditable is only as tall as its content, so a click in the empty space below it
    // would otherwise land on the scroll region and focus nothing. Redirect those to the editor,
    // caret at the end. Clicks on the text itself fall through untouched.
    const focusOnBlankClick = (e: MouseEvent<HTMLDivElement>) => {
        if (disabled) return
        const target = e.target as HTMLElement
        if (target.closest('[contenteditable="true"]')) return
        // Classic (space-taking) scrollbars dispatch mousedown to the scroll box itself; without
        // this the handler would preventDefault the drag and jerk the caret to the end.
        const rect = e.currentTarget.getBoundingClientRect()
        if (
            e.clientX - rect.left >= e.currentTarget.clientWidth ||
            e.clientY - rect.top >= e.currentTarget.clientHeight
        )
            return
        const input = e.currentTarget.querySelector<HTMLElement>('[contenteditable="true"]')
        if (!input) return
        e.preventDefault()
        input.focus()
        const range = document.createRange()
        range.selectNodeContents(input)
        range.collapse(false)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
    }

    // `md-prose` scopes the document prose styles (Option B) defined in editor-theme.css to these
    // Markdown editors only, so the shared prompt/chat editor theme is untouched.
    const body = (
        <div className={cn("flex flex-col overflow-hidden", grow && "min-h-0 flex-1")}>
            {toolbar}
            {/* Read-only text has nothing focusable, and a scroll region needs the keyboard. */}
            <div
                ref={scrollRef}
                data-in-form={inForm ? "" : undefined}
                {...(disabled ? {tabIndex: 0, role: "region", "aria-label": ariaLabel} : {})}
                className="md-prose relative min-h-0 flex-1 overflow-y-auto"
                onMouseDown={focusOnBlankClick}
            >
                <SharedEditor
                    id={editorId}
                    noProvider
                    editorType="borderless"
                    className="!border-transparent hover:!border-transparent focus:!border-transparent"
                    initialValue={text}
                    value={text}
                    handleChange={handleChange}
                    disableDebounce={immediate}
                    disabled={disabled}
                    placeholder={placeholder}
                    editorProps={{
                        codeOnly: false,
                        enableTokens: false,
                        noProvider: true,
                        ariaLabel,
                    }}
                    syncWithInitialValueChanges
                />
            </div>
        </div>
    )

    return (
        <EditorProvider
            id={editorId}
            codeOnly={false}
            enableTokens={false}
            showToolbar={false}
            disabled={Boolean(disabled)}
            loadingSkeleton={loadingSkeleton}
            // `!`: the provider hardcodes a `min-h-[70px]` floor that would block shrinking.
            className={grow ? "!min-h-0 flex-1" : undefined}
        >
            {dropEnabled ? (
                <div
                    className={cn("relative", grow && "flex min-h-0 flex-1 flex-col")}
                    onDragOverCapture={handleDragOver}
                    onDragLeaveCapture={handleDragLeave}
                    onDropCapture={handleDrop}
                >
                    {body}
                    {dragOver ? (
                        <div className="pointer-events-none absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-foreground bg-background/90">
                            <UploadSimpleIcon aria-hidden className="size-4" />
                            <span className="text-label text-foreground">
                                {t("entityUi.schemaControls.dropMarkdown")}
                            </span>
                        </div>
                    ) : null}
                </div>
            ) : (
                body
            )}
            <MarkdownViewSync enabled={markdownView} onApplied={onViewApplied} />
            <CodeHighlightSync />
            {inForm ? <TabLeavesPlugin /> : null}
            {onLinkClick ? <LinkClickSync onLinkClick={onLinkClick} /> : null}
            {autoFocus && !disabled ? (
                <FocusStartOnMount hasContent={Boolean(value)} scrollRef={scrollRef} />
            ) : null}
            {/* Source view wraps the whole document in one markdown CodeNode — its picker is
                meaningless there, so the menu is for author-inserted blocks in rich text only. */}
            {!markdownView && <CodeBlockLanguageMenu editable={!disabled} corner={inForm} />}
        </EditorProvider>
    )
}
