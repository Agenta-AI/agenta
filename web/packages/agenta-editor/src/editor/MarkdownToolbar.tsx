/** Formatting toolbar for the rich-text Lexical editor; render it inside an `EditorProvider`. */
import {
    type KeyboardEvent,
    type ReactElement,
    type ReactNode,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import uiEditorCatalog from "@agenta/i18n/catalogs/ui.editor"
import {shortcutFaces} from "@agenta/shared/utils"
import {SimpleTooltip} from "@agenta/ui/composed"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {DotsIcon} from "@agenta/ui/icons"
import {useIsMacPlatform} from "@agenta/ui/shortcuts"
import {cn} from "@agenta/ui/ui"
import {Button} from "@agenta/ui/ui"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {Input} from "@agenta/ui/ui"
import {Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"
import {$createCodeNode, $isCodeNode} from "@lexical/code"
import {$isLinkNode, TOGGLE_LINK_COMMAND} from "@lexical/link"
import {INSERT_ORDERED_LIST_COMMAND, INSERT_UNORDERED_LIST_COMMAND, ListNode} from "@lexical/list"
import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {
    $createHeadingNode,
    $createQuoteNode,
    $isHeadingNode,
    $isQuoteNode,
} from "@lexical/rich-text"
import {$setBlocksType} from "@lexical/selection"
import {
    $deleteTableColumnAtSelection,
    $deleteTableRowAtSelection,
    $getTableCellNodeFromLexicalNode,
    $getTableNodeFromLexicalNodeOrThrow,
    $insertTableColumnAtSelection,
    $insertTableRowAtSelection,
    INSERT_TABLE_COMMAND,
} from "@lexical/table"
import {$getNearestNodeOfType} from "@lexical/utils"
import {
    ArrowDownIcon,
    ArrowLeftIcon,
    ArrowRightIcon,
    ArrowUpIcon,
    CaretDownIcon,
    CheckIcon,
    CodeBlockIcon,
    CodeIcon,
    LinkBreakIcon,
    LinkIcon as LinkIcon,
    ListBulletsIcon,
    ListNumbersIcon,
    QuotesIcon,
    TableIcon as TableIcon,
    TextAaIcon,
    TextBIcon,
    TextHOneIcon,
    TextHThreeIcon,
    TextHTwoIcon,
    TextItalicIcon,
    TextStrikethroughIcon,
    TextTIcon,
    TrashIcon,
} from "@phosphor-icons/react"
import {
    $createParagraphNode,
    $getRoot,
    $getSelection,
    $isRangeSelection,
    $setSelection,
    type BaseSelection,
    type ElementNode,
    type LexicalNode,
    FORMAT_TEXT_COMMAND,
    type TextFormatType,
} from "lexical"

const BLOCK_TYPES = [
    {key: "paragraph", labelKey: "ui.editor.normalText"},
    {key: "h1", labelKey: "ui.editor.heading1"},
    {key: "h2", labelKey: "ui.editor.heading2"},
    {key: "h3", labelKey: "ui.editor.heading3"},
    {key: "quote", labelKey: "ui.editor.quote"},
    {key: "code", labelKey: "ui.editor.codeBlock"},
] as const

/** A text style's mark, on its button and in the menus. */
const BLOCK_ICONS = {
    paragraph: TextTIcon,
    h1: TextHOneIcon,
    h2: TextHTwoIcon,
    h3: TextHThreeIcon,
    quote: QuotesIcon,
    code: CodeBlockIcon,
} as const

export interface MarkdownToolbarProps {
    /** Disable the buttons (e.g. while the editor shows raw Markdown source or is read-only). */
    disabled?: boolean
    /** "end": the tools sit at the end of the host's row. */
    align?: "start" | "end"
    /** "field": six small tools for a text box in a form; the others are behind "···". */
    variant?: "document" | "field"
}

// Quiet icon buttons; aria-pressed shows the kit's selected look.
const TOOL_CLASS =
    "text-muted-foreground hover:text-foreground aria-pressed:bg-selected aria-pressed:text-foreground"
const TOOL = {
    document: {
        size: "icon-sm",
        className: cn(TOOL_CLASS, "[&_svg:not([class*='size-'])]:size-4"),
    },
    field: {
        size: "icon-xs",
        className: cn(
            TOOL_CLASS,
            "[&_svg:not([class*='size-'])]:size-3.5 in-data-[part-size=phone]:h-8.5 in-data-[part-size=phone]:w-10",
        ),
    },
} as const

/** A tooltip over a Radix `asChild` trigger: the span keeps the two triggers apart. */
const Tip = ({title, children}: {title: string; children: ReactElement}) => (
    <SimpleTooltip title={title}>
        <span className="inline-flex shrink-0">{children}</span>
    </SimpleTooltip>
)

/** Keep focus (and the Lexical selection) in the editor when a menu item is pressed. */
const keepEditorSelection = (e: {preventDefault: () => void}) => e.preventDefault()

/** A compact rows×cols grid the user hovers to pick a table size, like Notion / the Lexical demo. */
function TableSizePicker({onPick}: {onPick: (rows: number, cols: number) => void}) {
    const t = useT(uiEditorCatalog, commonCatalog)
    const COLS = 6
    const ROWS = 5
    const [hover, setHover] = useState({rows: 0, cols: 0})
    return (
        <div className="flex flex-col gap-1.5">
            <div
                className="grid w-fit gap-1"
                style={{gridTemplateColumns: `repeat(${COLS}, 1fr)`}}
                onMouseLeave={() => setHover({rows: 0, cols: 0})}
            >
                {Array.from({length: COLS * ROWS}, (_, i) => {
                    const r = Math.floor(i / COLS) + 1
                    const c = (i % COLS) + 1
                    const on = r <= hover.rows && c <= hover.cols
                    return (
                        <button
                            key={i}
                            type="button"
                            aria-label={t("ui.editor.tableSize", {rows: r, columns: c})}
                            onMouseEnter={() => setHover({rows: r, cols: c})}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => onPick(r, c)}
                            className={`size-4 rounded-sm border border-solid border-border p-0 transition-colors ${on ? "bg-selected" : "bg-transparent"}`}
                        />
                    )
                })}
            </div>
            <span className="text-meta font-normal text-muted-foreground">
                {hover.rows > 0 ? `${hover.rows} × ${hover.cols}` : t("ui.editor.insertTable")}
            </span>
        </div>
    )
}

/** The block-type menu's key for a top-level block. */
const blockTypeOf = (block: LexicalNode | null): string =>
    block && $isHeadingNode(block)
        ? block.getTag()
        : block && $isQuoteNode(block)
          ? "quote"
          : block && $isCodeNode(block)
            ? "code"
            : "paragraph"

/** The block under the caret, or the first block before the editor has a caret. */
const $currentBlockType = (): string => {
    const selection = $getSelection()
    if ($isRangeSelection(selection))
        return blockTypeOf(selection.anchor.getNode().getTopLevelElement())
    return blockTypeOf($getRoot().getFirstChild())
}

export function MarkdownToolbar({
    disabled = false,
    align = "start",
    variant = "document",
}: MarkdownToolbarProps) {
    const tool = TOOL[variant]
    const t = useT(uiEditorCatalog, commonCatalog)
    const [editor] = useLexicalComposerContext()
    const [active, setActive] = useState({
        bold: false,
        italic: false,
        strikethrough: false,
        code: false,
        bullet: false,
        ordered: false,
        link: false,
        insideTable: false,
    })
    // The current block type (paragraph / h1-h3 / quote / code), shown in the block-type menu.
    // Read at mount, so the menu does not flip from "Normal text" when the caret lands.
    const [blockType, setBlockType] = useState<string>(() =>
        editor.getEditorState().read($currentBlockType),
    )
    // The URL under the caret (empty when not on a link), seeded into the link popover.
    const [linkUrl, setLinkUrl] = useState("")
    const [linkOpen, setLinkOpen] = useState(false)
    const [linkDraft, setLinkDraft] = useState("")
    const [tableOpen, setTableOpen] = useState(false)
    // The editor selection when the link popover opened, restored before the link applies.
    const linkSelection = useRef<BaseSelection | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    useScrollFadeEdges(scrollRef, {axis: "x"})
    const mac = useIsMacPlatform()
    // Lexical's own bindings for bold and italic.
    const modKey = (key: string) => shortcutFaces({modifiers: ["mod"], key}, mac)

    useEffect(() => {
        return editor.registerUpdateListener(({editorState}) => {
            editorState.read(() => {
                const selection = $getSelection()
                if (!$isRangeSelection(selection)) return
                const anchorNode = selection.anchor.getNode()
                const block = anchorNode.getTopLevelElement()
                const listNode = $getNearestNodeOfType(anchorNode, ListNode)
                const listType = listNode ? listNode.getListType() : null
                const parent = anchorNode.getParent()
                const linkNode = $isLinkNode(anchorNode)
                    ? anchorNode
                    : $isLinkNode(parent)
                      ? parent
                      : null
                setLinkUrl(linkNode ? linkNode.getURL() : "")
                setBlockType(blockTypeOf(block))
                setActive({
                    bold: selection.hasFormat("bold"),
                    italic: selection.hasFormat("italic"),
                    strikethrough: selection.hasFormat("strikethrough"),
                    code: selection.hasFormat("code"),
                    bullet: listType === "bullet",
                    ordered: listType === "number",
                    link: Boolean(linkNode),
                    insideTable: $getTableCellNodeFromLexicalNode(anchorNode) !== null,
                })
            })
        })
    }, [editor])

    const formatText = useCallback(
        (format: TextFormatType) => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format),
        [editor],
    )

    const setBlock = useCallback(
        (create: () => ElementNode) => {
            editor.update(() => {
                const selection = $getSelection()
                if ($isRangeSelection(selection)) $setBlocksType(selection, create)
            })
        },
        [editor],
    )

    // A multi-line code block is one code node with the text written back (not one node per line).
    const formatBlock = useCallback(
        (key: string) => {
            if (key === "code") {
                editor.update(() => {
                    const selection = $getSelection()
                    if (!$isRangeSelection(selection)) return
                    if (selection.isCollapsed()) {
                        $setBlocksType(selection, () => $createCodeNode())
                    } else {
                        const text = selection.getTextContent()
                        selection.insertNodes([$createCodeNode()])
                        const next = $getSelection()
                        if ($isRangeSelection(next)) next.insertRawText(text)
                    }
                })
                return
            }
            if (key === "quote") setBlock(() => $createQuoteNode())
            else if (key === "h1" || key === "h2" || key === "h3")
                setBlock(() => $createHeadingNode(key))
            else setBlock(() => $createParagraphNode())
        },
        [editor, setBlock],
    )

    const toggleLink = useCallback(
        (url: string | null) => {
            const saved = linkSelection.current
            editor.update(() => {
                if (saved) $setSelection(saved.clone())
                editor.dispatchCommand(TOGGLE_LINK_COMMAND, url)
            })
            setLinkOpen(false)
        },
        [editor],
    )

    const applyLink = useCallback(
        () => toggleLink(linkDraft.trim() || null),
        [toggleLink, linkDraft],
    )
    const removeLink = useCallback(() => toggleLink(null), [toggleLink])

    // Keep Enter and Escape out of the editor: Enter there would replace the selected text.
    const onLinkKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key !== "Enter" && e.key !== "Escape") return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === "Enter") applyLink()
        else setLinkOpen(false)
    }

    const insertTable = useCallback(
        (rows: number, cols: number) => {
            editor.dispatchCommand(INSERT_TABLE_COMMAND, {
                rows: String(rows),
                columns: String(cols),
                includeHeaders: true,
            })
            setTableOpen(false)
        },
        [editor],
    )

    const runTableOp = useCallback((op: () => void) => editor.update(op), [editor])

    const deleteTable = useCallback(
        () =>
            runTableOp(() => {
                const sel = $getSelection()
                if (!$isRangeSelection(sel)) return
                const cell = $getTableCellNodeFromLexicalNode(sel.anchor.getNode())
                if (!cell) return
                $getTableNodeFromLexicalNodeOrThrow(cell).remove()
            }),
        [runTableOp],
    )

    const button = (
        key: string,
        label: string,
        icon: ReactNode,
        onClick: () => void,
        isActive = false,
        shortcut?: string[],
    ) => (
        <SimpleTooltip key={key} title={label} shortcut={shortcut}>
            <Button
                type="button"
                variant="ghost"
                size={tool.size}
                aria-label={label}
                aria-pressed={isActive}
                disabled={disabled}
                // Keep focus (and the selection) in the editor.
                onMouseDown={keepEditorSelection}
                onClick={onClick}
                className={tool.className}
            >
                {icon}
            </Button>
        </SimpleTooltip>
    )

    const divider = <span className="mx-1 h-4 w-px shrink-0 bg-border-muted" aria-hidden />

    const blockLabel = t(
        BLOCK_TYPES.find((b) => b.key === blockType)?.labelKey ?? "ui.editor.normalText",
    )

    // The bar's own width; "wide" is a 640px pane without its insets.
    const roomRef = useRef<HTMLDivElement | null>(null)
    const [room, setRoom] = useState<"wide" | "full" | "mid" | "min">("full")
    useEffect(() => {
        const el = roomRef.current
        if (!el || typeof ResizeObserver === "undefined") return undefined
        const observer = new ResizeObserver(([entry]) => {
            const width = entry.contentRect.width
            setRoom(width >= 608 ? "wide" : width >= 352 ? "full" : width >= 200 ? "mid" : "min")
        })
        observer.observe(el)
        return () => observer.disconnect()
    }, [])
    const inline = room === "wide" || room === "full"

    const blockItems = BLOCK_TYPES.map((b) => {
        const Icon = BLOCK_ICONS[b.key]
        return (
            <DropdownMenuItem
                key={b.key}
                aria-current={b.key === blockType || undefined}
                onMouseDown={keepEditorSelection}
                onSelect={() => formatBlock(b.key)}
            >
                <Icon />
                {t(b.labelKey)}
                {b.key === blockType ? <CheckIcon aria-hidden className="ml-auto" /> : null}
            </DropdownMenuItem>
        )
    })

    // Opening the link field keeps the editor's selection.
    const openLink = (next: boolean) => {
        setLinkOpen(next)
        if (!next) return
        setLinkDraft(linkUrl)
        linkSelection.current = editor.getEditorState().read(() => $getSelection()?.clone() ?? null)
    }

    const insertTableItem = (
        <DropdownMenuItem onMouseDown={keepEditorSelection} onSelect={() => insertTable(3, 3)}>
            <TableIcon />
            {t("ui.editor.insertTable")}
        </DropdownMenuItem>
    )

    const aaMenu = (
        <DropdownMenu>
            <Tip title={t("ui.editor.formatting")}>
                <DropdownMenuTrigger asChild disabled={disabled}>
                    <Button
                        type="button"
                        variant="ghost"
                        size={tool.size}
                        aria-label={t("ui.editor.formatting")}
                        disabled={disabled}
                        onMouseDown={keepEditorSelection}
                        className={tool.className}
                    >
                        <TextAaIcon />
                    </Button>
                </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="start">
                {(
                    [
                        [
                            "bold",
                            <TextBIcon key="b" />,
                            t("ui.editor.bold"),
                            active.bold,
                            modKey("B"),
                        ],
                        [
                            "italic",
                            <TextItalicIcon key="i" />,
                            t("ui.editor.italic"),
                            active.italic,
                            modKey("I"),
                        ],
                        [
                            "strikethrough",
                            <TextStrikethroughIcon key="s" />,
                            t("ui.editor.strikethrough"),
                            active.strikethrough,
                        ],
                        ["code", <CodeIcon key="c" />, t("ui.editor.inlineCode"), active.code],
                    ] as const
                ).map(([format, icon, label, isActive, shortcut]) => (
                    <DropdownMenuItem
                        key={format}
                        className={cn(isActive && "bg-selected text-foreground")}
                        onMouseDown={keepEditorSelection}
                        onSelect={() => formatText(format)}
                    >
                        {icon}
                        {label}
                        {shortcut ? (
                            <DropdownMenuShortcut>{shortcut.join("")}</DropdownMenuShortcut>
                        ) : null}
                    </DropdownMenuItem>
                ))}
                {/* What the narrow bar has no room for. */}
                <DropdownMenuSeparator />
                {blockItems}
                <DropdownMenuSeparator />
                {room === "min" ? (
                    <DropdownMenuItem
                        className={cn(active.bullet && "bg-selected text-foreground")}
                        onMouseDown={keepEditorSelection}
                        onSelect={() =>
                            editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
                        }
                    >
                        <ListBulletsIcon />
                        {t("ui.editor.bulletedList")}
                    </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                    className={cn(active.ordered && "bg-selected text-foreground")}
                    onMouseDown={keepEditorSelection}
                    onSelect={() => editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)}
                >
                    <ListNumbersIcon />
                    {t("ui.editor.numberedList")}
                </DropdownMenuItem>
                {room === "min" && !active.insideTable ? insertTableItem : null}
            </DropdownMenuContent>
        </DropdownMenu>
    )

    const tableItems = (
        <>
            <DropdownMenuItem
                onMouseDown={keepEditorSelection}
                onSelect={() => runTableOp(() => $insertTableRowAtSelection(false))}
            >
                <ArrowUpIcon aria-hidden />
                {t("ui.editor.insertRowAbove")}
            </DropdownMenuItem>
            <DropdownMenuItem
                onMouseDown={keepEditorSelection}
                onSelect={() => runTableOp(() => $insertTableRowAtSelection(true))}
            >
                <ArrowDownIcon aria-hidden />
                {t("ui.editor.insertRowBelow")}
            </DropdownMenuItem>
            <DropdownMenuItem
                onMouseDown={keepEditorSelection}
                onSelect={() => runTableOp(() => $insertTableColumnAtSelection(false))}
            >
                <ArrowLeftIcon aria-hidden />
                {t("ui.editor.insertColumnLeft")}
            </DropdownMenuItem>
            <DropdownMenuItem
                onMouseDown={keepEditorSelection}
                onSelect={() => runTableOp(() => $insertTableColumnAtSelection(true))}
            >
                <ArrowRightIcon aria-hidden />
                {t("ui.editor.insertColumnRight")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
                variant="destructive"
                onMouseDown={keepEditorSelection}
                onSelect={() => runTableOp(() => $deleteTableRowAtSelection())}
            >
                <TrashIcon aria-hidden />
                {t("ui.editor.deleteRow")}
            </DropdownMenuItem>
            <DropdownMenuItem
                variant="destructive"
                onMouseDown={keepEditorSelection}
                onSelect={() => runTableOp(() => $deleteTableColumnAtSelection())}
            >
                <TrashIcon aria-hidden />
                {t("ui.editor.deleteColumn")}
            </DropdownMenuItem>
            <DropdownMenuItem
                variant="destructive"
                onMouseDown={keepEditorSelection}
                onSelect={deleteTable}
            >
                <TrashIcon aria-hidden />
                {t("ui.editor.deleteTable")}
            </DropdownMenuItem>
        </>
    )

    const moreMenu = (
        <DropdownMenu>
            <Tip title={t("ui.editor.formatting")}>
                <DropdownMenuTrigger asChild disabled={disabled}>
                    <Button
                        type="button"
                        variant="ghost"
                        size={tool.size}
                        aria-label={t("ui.editor.formatting")}
                        disabled={disabled}
                        onMouseDown={keepEditorSelection}
                        className={tool.className}
                    >
                        <DotsIcon />
                    </Button>
                </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="end">
                {blockItems}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    className={cn(active.strikethrough && "bg-selected text-foreground")}
                    onMouseDown={keepEditorSelection}
                    onSelect={() => formatText("strikethrough")}
                >
                    <TextStrikethroughIcon />
                    {t("ui.editor.strikethrough")}
                </DropdownMenuItem>
                {active.insideTable ? (
                    <>
                        <DropdownMenuSeparator />
                        {tableItems}
                    </>
                ) : (
                    insertTableItem
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    )

    const boldTool = button(
        "b",
        t("ui.editor.bold"),
        <TextBIcon />,
        () => formatText("bold"),
        active.bold,
        modKey("B"),
    )
    const italicTool = button(
        "i",
        t("ui.editor.italic"),
        <TextItalicIcon />,
        () => formatText("italic"),
        active.italic,
        modKey("I"),
    )
    const codeTool = button(
        "code",
        t("ui.editor.inlineCode"),
        <CodeIcon />,
        () => formatText("code"),
        active.code,
    )
    const numberedTool = button(
        "ol",
        t("ui.editor.numberedList"),
        <ListNumbersIcon />,
        () => editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined),
        active.ordered,
    )
    const bulletedTool = button(
        "ul",
        t("ui.editor.bulletedList"),
        <ListBulletsIcon />,
        () => editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined),
        active.bullet,
    )
    const linkTool = (
        <Popover open={disabled ? false : linkOpen} onOpenChange={openLink}>
            <Tip title={t("ui.editor.link")}>
                <PopoverTrigger asChild disabled={disabled}>
                    <Button
                        type="button"
                        variant="ghost"
                        size={tool.size}
                        aria-label={t("ui.editor.link")}
                        aria-pressed={active.link}
                        disabled={disabled}
                        onMouseDown={keepEditorSelection}
                        className={tool.className}
                    >
                        <LinkIcon />
                    </Button>
                </PopoverTrigger>
            </Tip>
            <PopoverContent side="bottom" align="center" className="p-3">
                <div className="flex w-60 flex-col gap-2">
                    <Input
                        autoFocus
                        value={linkDraft}
                        placeholder="https://example.com"
                        onChange={(e) => setLinkDraft(e.target.value)}
                        onKeyDown={onLinkKeyDown}
                    />
                    <div className="flex items-center justify-between gap-2">
                        {active.link ? (
                            <Button variant="destructive-ghost" size="sm" onClick={removeLink}>
                                {<LinkBreakIcon size={13} />}
                                {t("common.remove")}
                            </Button>
                        ) : (
                            <span />
                        )}
                        <Button variant="default" size="sm" onClick={applyLink}>
                            {active.link ? t("common.update") : t("ui.editor.addLink")}
                        </Button>
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    )

    if (variant === "field")
        return (
            <div className="flex w-full min-w-0 items-center gap-0.5">
                {boldTool}
                {italicTool}
                {bulletedTool}
                {numberedTool}
                {divider}
                {linkTool}
                {codeTool}
                <span className="ml-auto flex">{moreMenu}</span>
            </div>
        )

    const bar = (
        // Narrow widths scroll sideways with faded edges instead of wrapping.
        <div
            ref={scrollRef}
            className={cn(
                "ag-scroll-fade-x flex min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                align === "end" && "justify-end",
            )}
        >
            {room === "wide" ? (
                BLOCK_TYPES.map((b) => {
                    const Icon = BLOCK_ICONS[b.key]
                    return button(
                        b.key,
                        t(b.labelKey),
                        <Icon />,
                        // The pressed style again returns the block to plain text.
                        () => formatBlock(blockType === b.key ? "paragraph" : b.key),
                        blockType === b.key,
                    )
                })
            ) : inline ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild disabled={disabled}>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={t("ui.editor.textStyle")}
                            disabled={disabled}
                            onMouseDown={keepEditorSelection}
                            className="gap-1 font-normal leading-5"
                        >
                            <span className="truncate">{blockLabel}</span>
                            <CaretDownIcon className="ag-caret size-3 shrink-0 text-muted-foreground" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">{blockItems}</DropdownMenuContent>
                </DropdownMenu>
            ) : (
                aaMenu
            )}
            {room === "min" ? null : divider}
            {inline ? (
                <>
                    {boldTool}
                    {italicTool}
                    {button(
                        "s",
                        t("ui.editor.strikethrough"),
                        <TextStrikethroughIcon />,
                        () => formatText("strikethrough"),
                        active.strikethrough,
                    )}
                    {codeTool}
                    {divider}
                </>
            ) : null}
            {room === "min" ? null : bulletedTool}
            {inline ? (
                <>
                    {numberedTool}
                    {divider}
                </>
            ) : null}
            {linkTool}

            {/* Inside a table: the row/column menu. Elsewhere: the size picker. */}
            {active.insideTable && !disabled ? (
                <DropdownMenu>
                    <Tip title={t("ui.editor.tableOptions")}>
                        <DropdownMenuTrigger asChild>
                            <Button
                                type="button"
                                variant="ghost"
                                size={tool.size}
                                aria-label={t("ui.editor.tableOptions")}
                                onMouseDown={keepEditorSelection}
                                className={tool.className}
                            >
                                <TableIcon />
                            </Button>
                        </DropdownMenuTrigger>
                    </Tip>
                    <DropdownMenuContent align="start">{tableItems}</DropdownMenuContent>
                </DropdownMenu>
            ) : room === "min" ? null : (
                <Popover open={disabled ? false : tableOpen} onOpenChange={setTableOpen}>
                    <Tip title={t("ui.editor.insertTable")}>
                        <PopoverTrigger asChild disabled={disabled}>
                            <Button
                                type="button"
                                variant="ghost"
                                size={tool.size}
                                aria-label={t("ui.editor.insertTable")}
                                disabled={disabled}
                                onMouseDown={keepEditorSelection}
                                className={tool.className}
                            >
                                <TableIcon />
                            </Button>
                        </PopoverTrigger>
                    </Tip>
                    <PopoverContent
                        side="bottom"
                        align="center"
                        className="p-3"
                        // Leave focus in the editor.
                        onOpenAutoFocus={(e) => e.preventDefault()}
                    >
                        <TableSizePicker onPick={insertTable} />
                    </PopoverContent>
                </Popover>
            )}
        </div>
    )
    return (
        <div ref={roomRef} className="w-full min-w-0">
            {bar}
        </div>
    )
}
