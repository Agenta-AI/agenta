import {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type ReactNode,
    type Ref,
} from "react"

import {useT} from "@agenta/i18n"
import chatChatTableCatalog from "@agenta/i18n/catalogs/chat.chatTable"
import {downloadCsv} from "@agenta/shared/utils"
import {SimpleTooltip as Tooltip} from "@agenta/ui/composed"
import {Button, cn, Dialog, DialogContent, DialogTitle} from "@agenta/ui/ui"
import {ArrowsOutSimple, Check, Copy, DownloadSimple} from "@phosphor-icons/react"

import {
    cellKey,
    cellLayouts,
    tableModel,
    toCsv,
    toMarkdown,
    type CellLayout,
    type HastNode,
} from "./chatTableModel"

const LayoutContext = createContext<Map<string, CellLayout> | null>(null)
/** The frame scrolls sideways: its first column stays put. */
const PinnedContext = createContext(false)

const COPIED_MS = 1500

/** A horizontally scrolling box; its first column pins while the table is wider than it. */
const TableScroller = ({children}: {children: ReactNode}) => {
    const ref = useRef<HTMLDivElement>(null)
    const [overflowing, setOverflowing] = useState(false)
    useEffect(() => {
        const box = ref.current
        if (!box || typeof ResizeObserver === "undefined") return
        const measure = () => setOverflowing(box.scrollWidth > box.clientWidth + 1)
        const observer = new ResizeObserver(measure)
        observer.observe(box)
        // The table grows as rows stream in while the box keeps its width.
        if (box.firstElementChild) observer.observe(box.firstElementChild)
        measure()
        return () => observer.disconnect()
    }, [])
    return (
        <PinnedContext.Provider value={overflowing}>
            <div ref={ref} className="overflow-x-auto">
                {children}
            </div>
        </PinnedContext.Provider>
    )
}

const ToolbarButton = ({
    label,
    onClick,
    children,
    ref,
}: {
    ref?: Ref<HTMLButtonElement>
    label: string
    onClick: () => void
    children: ReactNode
}) => (
    <Tooltip title={label}>
        <Button
            ref={ref}
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            onClick={onClick}
            className="text-muted-foreground hover:text-foreground"
        >
            {children}
        </Button>
    </Tooltip>
)

const TABLE_CLASS =
    "w-full border-separate border-spacing-0 text-label leading-5 [&_thead]:bg-transparent [&_tbody_tr]:hover:bg-accent"

/** A markdown table in a frame: the body scrolls; size, copy, download and expand sit in a footer. */
export const ChatTable = ({node, children}: {node?: HastNode; children?: ReactNode}) => {
    const model = useMemo(
        () =>
            node
                ? tableModel(node)
                : {header: [], rows: [], columns: [], markdown: {header: [], rows: []}},
        [node],
    )
    const layouts = useMemo(() => (node ? cellLayouts(node, model) : null), [node, model])
    const t = useT(chatChatTableCatalog)
    const [expanded, setExpanded] = useState(false)
    const expandRef = useRef<HTMLButtonElement>(null)
    const [copied, setCopied] = useState(false)
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(
        () => () => {
            if (copiedTimer.current) clearTimeout(copiedTimer.current)
        },
        [],
    )

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(toMarkdown(model))
            setCopied(true)
            if (copiedTimer.current) clearTimeout(copiedTimer.current)
            copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS)
        } catch {
            setCopied(false)
        }
    }
    const summary = t("chat.chatTable.summary", {
        rows: t("chat.chatTable.rows", {count: model.rows.length}),
        columns: t("chat.chatTable.columns", {count: model.header.length}),
    })
    const table = <table className={TABLE_CLASS}>{children}</table>

    return (
        <LayoutContext.Provider value={layouts}>
            <div className="my-3 min-w-0 overflow-hidden rounded-lg border border-border-muted bg-background">
                <TableScroller>{table}</TableScroller>
                {/* A quiet footer: the header row stays the table's own. */}
                <div className="flex items-center justify-between gap-2 border-0 border-t border-solid border-border-muted py-0.5 pl-3.5 pr-1.5">
                    <span className="min-w-0 truncate text-meta text-muted-foreground">
                        {summary}
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5">
                        <ToolbarButton
                            label={
                                copied
                                    ? t("chat.chatTable.copied")
                                    : t("chat.chatTable.copyAsMarkdown")
                            }
                            onClick={copy}
                        >
                            {copied ? <Check size={14} /> : <Copy size={14} />}
                        </ToolbarButton>
                        <ToolbarButton
                            label={t("chat.chatTable.downloadCsv")}
                            onClick={() => downloadCsv(toCsv(model), "table.csv")}
                        >
                            <DownloadSimple size={14} />
                        </ToolbarButton>
                        <ToolbarButton
                            ref={expandRef}
                            label={t("chat.chatTable.expand")}
                            onClick={() => setExpanded(true)}
                        >
                            <ArrowsOutSimple size={14} />
                        </ToolbarButton>
                    </div>
                </div>
            </div>
            <Dialog open={expanded} onOpenChange={setExpanded}>
                <DialogContent
                    className="max-w-6xl"
                    aria-describedby={undefined}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault()
                        expandRef.current?.focus()
                    }}
                >
                    <DialogTitle className="pr-8">{summary}</DialogTitle>
                    <div className="min-w-0 overflow-hidden rounded-lg border border-border-muted bg-background">
                        <TableScroller>{table}</TableScroller>
                    </div>
                </DialogContent>
            </Dialog>
        </LayoutContext.Provider>
    )
}

/** A header or body cell, laid out by its column: numbers right and unbroken, prose wrapping. */
export const ChatTableCell = ({
    as: Tag,
    node,
    style,
    children,
}: {
    as: "th" | "td"
    node?: HastNode
    style?: CSSProperties
    children?: ReactNode
}) => {
    const layouts = useContext(LayoutContext)
    const pinned = useContext(PinnedContext)
    const key = cellKey(node?.position)
    const layout = key ? layouts?.get(key) : undefined
    const header = Tag === "th"
    return (
        <Tag
            style={style}
            className={cn(
                "text-left",
                header
                    ? "h-9 whitespace-nowrap border-b border-border-muted bg-muted px-3.5 align-middle text-label text-muted-foreground"
                    : "border-b border-border-muted px-3.5 py-3 align-top [tr:last-child>&]:border-b-0",
                layout?.numeric
                    ? "whitespace-nowrap text-right tabular-nums"
                    : layout?.prose
                      ? "min-w-48"
                      : "whitespace-nowrap",
                layout?.first && !header && "font-medium",
                layout?.first &&
                    pinned &&
                    cn(
                        "sticky left-0 z-[1] border-r border-border-muted",
                        header ? "bg-muted" : "bg-background",
                    ),
            )}
        >
            {children}
        </Tag>
    )
}
