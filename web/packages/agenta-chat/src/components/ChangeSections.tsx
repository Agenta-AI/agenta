/**
 * The body of a change card (task 25.1): a header with the change's icon, title and path, then
 * its detail in one of four forms (a text diff, old and new values, an added or a removed item)
 * and its warning lines. Changes with the same title and path (the model and its reasoning) share
 * one header. Old values come from the server preview; without one the card shows the proposed
 * values and says so. The footer (the version note and the buttons) is the card's.
 */
import {createContext, useContext, useEffect, useState, type ReactNode} from "react"

import {computeTextDiffLines} from "@agenta/editor/diff"
import {useT, type CatalogKey, type TranslationValues} from "@agenta/i18n"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import chatPhoneDetailCatalog from "@agenta/i18n/catalogs/chat.phoneDetail"
import {IconTile} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {PhoneScreenHeader, useIsPhone} from "@agenta/ui/phone"
import {CollapseCaret, Sheet, SheetContent, SheetTitle} from "@agenta/ui/ui"
import {
    ArrowRight,
    Compass,
    Cpu,
    FileText,
    Gear,
    HardDrive,
    HardDrives,
    Plugs,
    Plus,
    ShieldCheck,
    Warning,
    Wrench,
    X,
    type Icon,
} from "@phosphor-icons/react"

import type {
    ApprovalChange,
    ApprovalChangeDetail,
    ApprovalChangeRiskLine,
    ApprovalChangeSection,
} from "../skin/types"

import {AgentMark, CHANGE_ROW, ChangeRowGuide, ChangeRowText, RowMark} from "./changeParts"

export const SECTION_ICON: Record<ApprovalChangeSection, Icon> = {
    instructions: FileText,
    model: Cpu,
    skills: Compass,
    mcps: HardDrives,
    integrations: Plugs,
    tools: Wrench,
    drives: HardDrive,
    permissions: ShieldCheck,
    settings: Gear,
}

/**
 * True inside a phone detail screen: a detail there shows whole, with no "View full diff". A
 * phone detail screen covers the screen, with a back arrow to the chat and the detail's name as
 * the title (M05); the desktop card opens the same detail in place.
 */
export const InPhoneDetail = createContext(false)

/** The classes of a phone detail screen's sheet: the whole screen, not the floating side panel. */
export const PHONE_DETAIL_SHEET_CLASS =
    "inset-0 w-full max-w-none gap-0 rounded-none pt-[env(safe-area-inset-top)] sm:max-w-none"
/** The scroll area under a phone detail screen's header. */
export const PHONE_DETAIL_BODY_CLASS =
    "ag-scroll-quiet min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"

/** Diff rows before "View full diff" takes over. */
const INLINE_DIFF_LINES = 6

// Added and removed rows of a full-screen diff take the status tint (M05).
const ADD_ROW = "bg-success/10 text-success"
const DEL_ROW = "bg-destructive/10 text-destructive"

/** One block of the card: the changes that share a title and a path. */
export interface ChangeBlock {
    title: string
    path: string[]
    section: ApprovalChangeSection
    changes: ApprovalChange[]
    risks: ApprovalChangeRiskLine[]
    fails: boolean
}

/** Groups neighbouring changes with the same title and path, so they share one header. */
export const groupChanges = (changes: ApprovalChange[]): ChangeBlock[] => {
    const blocks: ChangeBlock[] = []
    for (const change of changes) {
        const last = blocks[blocks.length - 1]
        const same =
            last &&
            last.title === change.title &&
            last.path.join("\u0000") === change.path.join("\u0000")
        const block = same
            ? last
            : {
                  title: change.title,
                  path: change.path,
                  section: change.section,
                  changes: [],
                  risks: [],
                  fails: false,
              }
        if (!same) blocks.push(block)
        block.changes.push(change)
        block.fails ||= Boolean(change.fails)
        for (const risk of change.risks) {
            if (!block.risks.some((known) => known.message === risk.message)) block.risks.push(risk)
        }
    }
    return mergeValueRows(blocks)
}

const onlyValues = (block: ChangeBlock) =>
    block.changes.every((change) => change.detail?.kind === "value_change")

/**
 * The model and its settings (the reasoning) read as one row: "claude-haiku-5-5 → default ·
 * Reasoning low". Consecutive model blocks of plain values join under the first one's name.
 */
const mergeValueRows = (blocks: ChangeBlock[]): ChangeBlock[] => {
    const merged: ChangeBlock[] = []
    for (const block of blocks) {
        const last = merged[merged.length - 1]
        if (
            last &&
            last.section === "model" &&
            block.section === "model" &&
            last.path[0] === block.path[0] &&
            onlyValues(last) &&
            onlyValues(block)
        ) {
            merged[merged.length - 1] = {
                ...last,
                path: last.path.slice(0, 1),
                changes: [...last.changes, ...block.changes],
                risks: [
                    ...last.risks,
                    ...block.risks.filter(
                        (risk) => !last.risks.some((known) => known.message === risk.message),
                    ),
                ],
                fails: last.fails || block.fails,
            }
            continue
        }
        merged.push(block)
    }
    return merged
}

interface DiffRow {
    type: "context" | "added" | "removed" | "fold"
    content: string
}

/** The hunks of a unified diff: the file header lines before the first `@@` go. A `---` or `+++`
 * inside a hunk is a changed line (a Markdown rule, a line that starts with `++`) and stays. */
const unifiedRows = (diff: string): DiffRow[] => {
    const lines = diff.split("\n")
    const start = lines.findIndex((line) => line.startsWith("@@"))
    return (start === -1 ? lines : lines.slice(start)).map((line) =>
        line.startsWith("@@")
            ? {type: "fold", content: ""}
            : line.startsWith("+")
              ? {type: "added", content: line.slice(1)}
              : line.startsWith("-")
                ? {type: "removed", content: line.slice(1)}
                : {type: "context", content: line.startsWith(" ") ? line.slice(1) : line},
    )
}

const linesOf = (text: string | undefined, type: DiffRow["type"]): DiffRow[] =>
    text === undefined ? [] : text.split("\n").map((content) => ({type, content}))

/** The rows of a text detail: all of them, and the short form the card shows first. */
export const diffRows = (
    detail: Extract<ApprovalChangeDetail, {kind: "text_diff"}>,
): {full: DiffRow[]; short: DiffRow[]} => {
    if (detail.diff) {
        const rows = unifiedRows(detail.diff)
        return {full: rows, short: rows}
    }
    // No preview: the proposed fragments, removed text then added text, with no context.
    if (detail.fragmentsOnly) {
        const rows = [
            ...(detail.edits ?? []).flatMap((edit) => [
                ...linesOf(edit.old, "removed"),
                ...linesOf(edit.new, "added"),
            ]),
            ...linesOf(detail.new, "added"),
        ]
        return {full: rows, short: rows}
    }
    const full = computeTextDiffLines(detail.old ?? "", detail.new ?? "") as DiffRow[]
    // Long unchanged runs fold to one row, with two lines of context around each change.
    const short = computeTextDiffLines(detail.old ?? "", detail.new ?? "", {
        enableFolding: true,
        contextLines: 2,
        foldThreshold: 3,
    }) as DiffRow[]
    return {full, short}
}

/** A quiet diff: tinted text only, no row fill (a diff inside an opened row). */
const QUIET_ADD_ROW = "text-success"
const QUIET_DEL_ROW = "text-destructive"

const DiffRows = ({
    rows,
    inset = "px-2",
    quiet = false,
}: {
    rows: DiffRow[]
    inset?: string
    quiet?: boolean
}) => (
    <>
        {rows.map((row, index) => (
            <div
                key={index}
                className={`flex ${inset} ${
                    row.type === "added"
                        ? quiet
                            ? QUIET_ADD_ROW
                            : ADD_ROW
                        : row.type === "removed"
                          ? quiet
                              ? QUIET_DEL_ROW
                              : DEL_ROW
                          : "text-muted-foreground"
                }`}
            >
                <span aria-hidden className="mr-1.5 w-2.5 shrink-0 opacity-60">
                    {row.type === "added" ? "+" : row.type === "removed" ? "−" : " "}
                </span>
                <span className="min-w-0 whitespace-pre-wrap break-words">
                    {row.type === "fold" ? "⋯" : row.content || " "}
                </span>
            </div>
        ))}
    </>
)

/**
 * A text diff: the first rows in the card, and "View full diff" for the rest. On the desktop the
 * link opens the whole diff in place; on a phone it opens it full screen (M05), titled by
 * `screenTitle`.
 */
const TextDiff = ({
    detail,
    screenTitle,
}: {
    detail: Extract<ApprovalChangeDetail, {kind: "text_diff"}>
    screenTitle: string
}) => {
    const t = useT(chatChangeCardCatalog)
    const tDetail = useT(chatPhoneDetailCatalog)
    const phone = useIsPhone()
    // A phone detail screen already shows the whole diff.
    const inDetail = useContext(InPhoneDetail)
    const [full, setFull] = useState(false)
    // The open state means "in place" on the desktop and "full screen" on a phone: a move across
    // the phone width closes it rather than turning one into the other.
    useEffect(() => setFull(false), [phone])
    const rows = diffRows(detail)
    const inPlace = (full && !phone) || inDetail
    const shown = inPlace ? rows.full : rows.short.slice(0, INLINE_DIFF_LINES)
    const more =
        !inPlace && (rows.short.length > INLINE_DIFF_LINES || rows.full.length > rows.short.length)
    return (
        <div className="flex flex-col gap-1">
            <div
                className="overflow-x-auto rounded-md bg-secondary py-1.5 text-code-sm"
                data-testid="change-diff"
            >
                <DiffRows rows={shown} quiet />
            </div>
            {more ? (
                <button
                    type="button"
                    onClick={() => setFull(true)}
                    className="cursor-pointer self-start rounded-sm border-0 bg-transparent p-0 text-meta text-muted-foreground focus-ring hover:text-foreground"
                    data-testid="change-full-diff"
                >
                    {t("chat.changeCard.viewFullDiff", {count: rows.full.length})}
                </button>
            ) : null}
            {phone && !inDetail ? (
                <Sheet open={full} onOpenChange={setFull}>
                    <SheetContent
                        side="right"
                        data-testid="change-phone-detail"
                        // The sheet is portaled out of the page, so it keeps the notch and home
                        // bar clear itself.
                        className={PHONE_DETAIL_SHEET_CLASS}
                        aria-describedby={undefined}
                    >
                        <PhoneScreenHeader
                            title={
                                <SheetTitle asChild className="font-semibold">
                                    <span>{screenTitle}</span>
                                </SheetTitle>
                            }
                            onBack={() => setFull(false)}
                            backTitle={tDetail("chat.phoneDetail.chat")}
                        />
                        <div className={PHONE_DETAIL_BODY_CLASS}>
                            <InPhoneDetail.Provider value>
                                <div
                                    className="overflow-x-auto rounded-md border border-solid border-border-muted bg-secondary py-1 text-code"
                                    data-testid="change-diff-full"
                                >
                                    <DiffRows rows={rows.full} />
                                </div>
                            </InPhoneDetail.Provider>
                        </div>
                    </SheetContent>
                </Sheet>
            ) : null}
        </div>
    )
}

const ValueChange = ({detail}: {detail: Extract<ApprovalChangeDetail, {kind: "value_change"}>}) => (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-meta">
        {detail.label ? <span className="text-muted-foreground">{detail.label}</span> : null}
        {detail.old !== undefined ? (
            <span
                className="whitespace-pre-wrap break-all font-mono text-muted-foreground"
                data-testid="change-old"
            >
                {detail.old}
            </span>
        ) : null}
        {detail.old !== undefined && detail.new !== undefined ? (
            <ArrowRight
                size={12}
                aria-hidden
                className="shrink-0 self-center text-muted-foreground"
            />
        ) : null}
        {detail.new !== undefined ? (
            <span
                className="whitespace-pre-wrap break-all font-mono text-foreground"
                data-testid="change-new"
            >
                {detail.new}
            </span>
        ) : null}
    </div>
)

const Item = ({detail}: {detail: Extract<ApprovalChangeDetail, {kind: "item"}>}) => {
    const t = useT(chatChangeCardCatalog)
    const added = detail.change === "added"
    const note = added ? (detail.address ?? detail.description) : t("chat.changeCard.itemRemoved")
    return (
        <div className="flex min-w-0 flex-col gap-1" data-testid={`change-item-${detail.change}`}>
            <div className="flex min-w-0 items-center gap-2">
                <span
                    aria-hidden
                    className={`flex shrink-0 items-center ${added ? "text-success" : "text-destructive"}`}
                >
                    {added ? <Plus size={12} /> : <X size={12} />}
                </span>
                <span className="truncate text-label text-foreground">{detail.name}</span>
                {note ? (
                    <span
                        className="min-w-0 flex-1 truncate text-meta text-muted-foreground"
                        title={note}
                    >
                        {note}
                    </span>
                ) : null}
            </div>
            {added && detail.address && detail.description ? (
                <span className="pl-5 text-meta text-muted-foreground">{detail.description}</span>
            ) : null}
            {added && detail.files?.length ? (
                <div className="flex flex-col gap-0.5 pl-5 text-meta">
                    {detail.files.map((file) => (
                        <span key={file.path} className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-mono text-foreground">{file.path}</span>
                            {file.executable ? (
                                <span className="text-muted-foreground">
                                    {t("chat.changeCard.canRun")}
                                </span>
                            ) : null}
                        </span>
                    ))}
                </div>
            ) : null}
        </div>
    )
}

const Detail = ({
    detail,
    screenTitle,
}: {
    detail: ApprovalChangeDetail
    /** The title of the change's full screen detail on a phone. */
    screenTitle: string
}) => {
    switch (detail.kind) {
        case "text_diff":
            return <TextDiff detail={detail} screenTitle={screenTitle} />
        case "value_change":
            return <ValueChange detail={detail} />
        case "item":
            return <Item detail={detail} />
        default:
            return null
    }
}

/** The header of a phone detail screen's block: the section's Mark, the title and the path. */
const ChangeHeader = ({
    icon: HeaderIcon,
    title,
    path,
}: {
    icon: Icon
    title: string
    path?: string[]
}) => {
    const joined = path?.join(" › ") ?? ""
    return (
        <div className="flex min-w-0 items-center gap-2">
            <IconTile size={24} aria-hidden>
                <HeaderIcon />
            </IconTile>
            <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label text-foreground">{title}</span>
                {joined ? (
                    <span
                        className="truncate text-meta text-muted-foreground"
                        title={joined}
                        data-testid="change-path"
                    >
                        {joined}
                    </span>
                ) : null}
            </div>
        </div>
    )
}

export const RiskLine = ({children}: {children: ReactNode}) => (
    <div
        role="note"
        className="flex items-start gap-2 rounded-lg bg-warning/10 px-2.5 py-2 text-meta text-warning"
        data-testid="change-risk"
    >
        <Warning size={14} aria-hidden className="mt-px shrink-0" />
        <span>{children}</span>
    </div>
)

/**
 * A block's label: its path, and the item it adds or removes. A grouped row shows it, and a phone
 * detail screen of the block takes it as its title.
 */
export const blockLabel = (block: ChangeBlock): string => {
    const item = block.changes.find((change) => change.detail?.kind === "item")?.detail
    const name = item?.kind === "item" ? item.name : undefined
    const path =
        name && block.path[block.path.length - 1] !== name ? [...block.path, name] : block.path
    return path.join(" › ") || block.title
}

/** A block whole, as a phone detail screen shows it: its header, its detail and its warnings. */
export const Block = ({block}: {block: ChangeBlock}) => (
    <div
        className={`flex min-w-0 flex-col gap-2 ${
            block.fails ? "rounded-md bg-destructive/10 p-2" : ""
        }`}
        data-fails={block.fails ? "true" : undefined}
    >
        <ChangeHeader icon={SECTION_ICON[block.section]} title={block.title} path={block.path} />
        <BlockDetail block={block} />
    </div>
)

/** Whether the card's main button removes: every change of it takes an item away. */
export const removesOnly = (changes: ApprovalChange[]): boolean =>
    changes.length > 0 &&
    changes.every((change) => change.detail?.kind === "item" && change.detail.change === "removed")

type Translate = (
    key: CatalogKey<typeof chatChangeCardStatesCatalog> | CatalogKey<typeof chatChangeCardCatalog>,
    values?: TranslationValues,
) => string

/** The short line a row shows beside its label: what the change does, in a few words. */
export const blockSummary = (block: ChangeBlock, t: Translate): string | undefined => {
    const detail = block.changes.find((change) => change.detail)?.detail
    if (!detail) return undefined
    switch (detail.kind) {
        case "text_diff": {
            const rows = diffRows(detail).full
            const added = rows.filter((row) => row.type === "added").length
            const removed = rows.filter((row) => row.type === "removed").length
            const addedText = t("chat.changeCardStates.linesAdded", {count: added})
            if (added && removed)
                return t("chat.changeCardStates.linesAddedRemoved", {
                    added: addedText,
                    removed,
                })
            if (added) return addedText
            if (removed) return t("chat.changeCardStates.linesRemoved", {count: removed})
            return undefined
        }
        case "value_change": {
            const value = (d: typeof detail) =>
                d.old !== undefined && d.new !== undefined
                    ? t("chat.changeCardStates.valueFromTo", {old: d.old, new: d.new})
                    : d.new
            // A merged row (the model and its reasoning): each later value names its field.
            const rest = block.changes
                .map((change) => change.detail)
                .filter((d): d is typeof detail => d?.kind === "value_change" && d !== detail)
                .map((d) => `${d.label} ${d.new ?? ""}`.trim())
            return [value(detail), ...rest].filter(Boolean).join(" · ")
        }
        case "item":
            if (detail.change === "removed") return t("chat.changeCard.itemRemoved")
            if (detail.files?.length)
                return t("chat.changeCardStates.filesCount", {count: detail.files.length})
            return detail.address ?? detail.description
        default:
            return undefined
    }
}

/**
 * One change as a summary row: the section's icon, the label and a few words, and the caret on the
 * right. On the desktop it opens in place to the change's full detail; on a phone it opens the
 * detail full screen (M05).
 */
/** A row's label: the block's path, and the field a lone value change names (Model › Reasoning). */
const rowLabel = (block: ChangeBlock): string => {
    const values = block.changes.filter((change) => change.detail?.kind === "value_change")
    const field =
        values.length === 1 && values[0].detail?.kind === "value_change"
            ? values[0].detail.label
            : undefined
    const last = block.path[block.path.length - 1]
    return field && field !== last ? [...block.path, field].join(" › ") : blockLabel(block)
}

/** Whether opening the row shows more than its summary: a diff or an item, not a lone value. */
const opensToMore = (block: ChangeBlock): boolean =>
    block.changes.some(
        (change) => change.detail?.kind === "text_diff" || change.detail?.kind === "item",
    ) ||
    // Plain values all read in the summary; other fields under one row still open.
    (!(block.section === "model" && onlyValues(block)) &&
        block.changes.filter((change) => change.detail?.kind === "value_change").length > 1)

export const ChangeSummaryRow = ({
    block,
    defaultOpen = false,
}: {
    block: ChangeBlock
    /** The card's only change: shown open. */
    defaultOpen?: boolean
}) => {
    const t = useT(chatChangeCardStatesCatalog, chatChangeCardCatalog)
    const tDetail = useT(chatPhoneDetailCatalog)
    const phone = useIsPhone()
    const [open, setOpen] = useState(defaultOpen && !phone)
    // A move across the phone width closes the row rather than turning one view into the other.
    useEffect(() => setOpen(defaultOpen && !phone), [phone])
    const SectionIcon = SECTION_ICON[block.section]
    const label = rowLabel(block)
    const summary = blockSummary(block, t)
    const inPlace = open && !phone
    // The change a refused preview names: its row is marked, so the card says which one fails.
    const rowCls = `${CHANGE_ROW} w-full rounded-md px-2 ${block.fails ? "bg-destructive/10" : ""}`
    const failsAttr = block.fails ? "true" : undefined
    const mark = (
        <RowMark tone={block.fails ? "danger" : "plain"}>
            <SectionIcon />
        </RowMark>
    )
    // A closed row still says its risk, under the row's text: "Approve all" never hides a warning.
    const risks = block.risks.map((risk) => (
        <div key={risk.message} className="pb-1 pl-9 pr-2">
            <RiskLine>{risk.message}</RiskLine>
        </div>
    ))
    // A lone value reads whole in the summary: the row has nothing more to open.
    if (!opensToMore(block)) {
        return (
            <div
                className="flex min-w-0 flex-col"
                data-testid="change-block-row"
                data-fails={failsAttr}
            >
                <div className={rowCls}>
                    {mark}
                    <ChangeRowText label={label} summary={summary} />
                </div>
                {risks}
            </div>
        )
    }
    return (
        <div
            className="flex min-w-0 flex-col"
            data-testid="change-block-row"
            data-fails={failsAttr}
        >
            <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={phone ? undefined : open}
                className={`${rowCls} cursor-pointer border-0 bg-transparent text-left focus-ring-inset hover:bg-accent`}
            >
                {mark}
                <ChangeRowText label={label} summary={summary} />
                <CollapseCaret open={inPlace} className="ml-auto" />
            </button>
            {phone ? (
                <Sheet open={open} onOpenChange={setOpen}>
                    <SheetContent
                        side="right"
                        data-testid="change-phone-detail"
                        className={PHONE_DETAIL_SHEET_CLASS}
                        aria-describedby={undefined}
                    >
                        <PhoneScreenHeader
                            title={
                                <SheetTitle asChild className="font-semibold">
                                    <span>{label}</span>
                                </SheetTitle>
                            }
                            onBack={() => setOpen(false)}
                            backTitle={tDetail("chat.phoneDetail.chat")}
                        />
                        <div className={PHONE_DETAIL_BODY_CLASS}>
                            <InPhoneDetail.Provider value>
                                <Block block={block} />
                            </InPhoneDetail.Provider>
                        </div>
                    </SheetContent>
                </Sheet>
            ) : null}
            {phone ? null : (
                <HeightCollapse open={inPlace}>
                    <ChangeRowGuide className="mx-2 mb-2 pt-0.5">
                        <BlockDetail block={block} />
                    </ChangeRowGuide>
                </HeightCollapse>
            )}
            {inPlace ? null : risks}
        </div>
    )
}

/** A block's detail with no header: what a summary row shows when it opens. */
export const BlockDetail = ({block}: {block: ChangeBlock}) => (
    <div className="flex min-w-0 flex-col gap-2">
        {block.changes.map((change, index) =>
            change.detail ? (
                <Detail key={index} detail={change.detail} screenTitle={blockLabel(block)} />
            ) : null,
        )}
        {block.risks.map((risk) => (
            <RiskLine key={risk.message}>{risk.message}</RiskLine>
        ))}
    </div>
)

/** The header every approval card and receipt shares: the Mark, the title and a meta line. */
export const ApprovalHeader = ({
    mark,
    title,
    meta,
}: {
    /** A 24 px Mark (`IconTile`, `AgentMark`). */
    mark: ReactNode
    title: string
    meta?: string
}) => (
    <div className="flex min-w-0 items-center gap-3 px-3 pb-2 pt-3">
        {mark}
        <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-label text-foreground" title={title}>
                {title}
            </span>
            {meta ? (
                <span className="truncate text-meta text-muted-foreground" title={meta}>
                    {meta}
                </span>
            ) : null}
        </div>
    </div>
)

/** The scroll area under an approval header: rows from edge to edge, capped in height. */
export const APPROVAL_BODY_CLASS =
    "ag-scroll-quiet flex max-h-60 min-w-0 flex-col overflow-y-auto px-1"

export const ChangeSections = ({
    changes,
    proposedValues,
    cannotApply,
    agentName,
    header,
    savesAs,
    workflowId,
}: {
    changes: ApprovalChange[]
    proposedValues?: boolean
    cannotApply?: boolean
    /** The name of the agent the changes are for. */
    agentName?: string
    /** The card's own header (`create_agent`); the changes then show under it. */
    header?: {title: string; path: string[]; note?: string}
    /** The version the approval saves, for the header's meta line. */
    savesAs?: number
    /** The agent the changes are for, for its Mark; a new agent has none yet. */
    workflowId?: string
}) => {
    const t = useT(chatChangeCardCatalog)
    const tStates = useT(chatChangeCardStatesCatalog)
    const blocks = groupChanges(changes)
    const created = header?.path[0]
    const title = created
        ? t("chat.changeCard.createNamed", {agent: created})
        : agentName
          ? t("chat.changeCard.updateNamed", {agent: agentName})
          : (blocks[0]?.title ?? "")
    const count = tStates("chat.changeCardStates.changesCount", {count: blocks.length})
    const meta = created
        ? [t("chat.changeCard.newAgent"), header?.note].filter(Boolean).join(" · ")
        : [
              count,
              savesAs !== undefined ? t("chat.changeCard.savesAsLower", {version: savesAs}) : "",
          ]
              .filter(Boolean)
              .join(" · ")
    return (
        <div className="flex min-w-0 flex-col" data-testid="change-sections">
            <ApprovalHeader
                mark={<AgentMark workflowId={created ? undefined : workflowId} />}
                title={title}
                meta={meta}
            />
            {proposedValues || cannotApply ? (
                <div className="flex flex-col gap-1 px-3 pb-1.5">
                    {proposedValues ? (
                        <p
                            className="m-0 text-meta text-muted-foreground"
                            data-testid="change-proposed"
                        >
                            {t("chat.changeCard.proposedValues")}
                        </p>
                    ) : null}
                    {cannotApply ? (
                        <p
                            className="m-0 text-meta text-destructive"
                            data-testid="change-cannot-apply"
                        >
                            {t("chat.changeCard.cannotApply")}
                        </p>
                    ) : null}
                </div>
            ) : null}
            {blocks.length ? (
                <div className={APPROVAL_BODY_CLASS}>
                    {blocks.map((block, index) => (
                        <ChangeSummaryRow
                            key={`${block.path.join("›")}-${index}`}
                            block={block}
                            defaultOpen={blocks.length === 1}
                        />
                    ))}
                </div>
            ) : null}
        </div>
    )
}
