import {useState, type ReactElement} from "react"

import {useT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import {DiffBox, DockBanner, DockRow, useDockPhone, type DiffLine} from "@agenta/ui/dock"
import {WarningIcon} from "@agenta/ui/icons"
import {HeightCollapse} from "@agenta/ui/layout"
import {BottomSheet} from "@agenta/ui/phone"
import {
    Button,
    CollapseCaret,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@agenta/ui/ui"

import {
    blockSummary,
    diffRows,
    rowLabel,
    type ChangeBlock,
    type DiffRow,
} from "../../components/ChangeSections"

/** Lines a row shows in the dock before "Show the full change". */
const INLINE_LINES = 6

const toLine = (row: DiffRow, fold: (count: number) => string): DiffLine =>
    row.type === "fold"
        ? {kind: "fold", text: fold(row.foldedLineCount ?? 0)}
        : {
              kind: row.type === "added" ? "add" : row.type === "removed" ? "remove" : "same",
              text: row.content || " ",
          }

/** Every line of a block, and the short form with long unchanged runs folded. */
const blockLines = (
    block: ChangeBlock,
    fold: (count: number) => string,
    canRun: string,
): {full: DiffLine[]; short: DiffLine[]} => {
    const full: DiffLine[] = []
    const short: DiffLine[] = []
    const both = (lines: DiffLine[]) => {
        full.push(...lines)
        short.push(...lines)
    }
    const values = block.changes.filter((change) => change.detail?.kind === "value_change")
    for (const change of block.changes) {
        const detail = change.detail
        if (!detail) continue
        switch (detail.kind) {
            case "text_diff": {
                const rows = diffRows(detail)
                full.push(...rows.full.map((row) => toLine(row, fold)))
                short.push(...rows.short.map((row) => toLine(row, fold)))
                break
            }
            case "value_change": {
                // Several values under one row name their field.
                const named = (value: string) =>
                    values.length > 1 && detail.label ? `${detail.label}: ${value}` : value
                both([
                    ...(detail.old !== undefined
                        ? [{kind: "remove" as const, text: named(detail.old)}]
                        : []),
                    ...(detail.new !== undefined
                        ? [{kind: "add" as const, text: named(detail.new)}]
                        : []),
                ])
                break
            }
            case "item": {
                const kind = detail.change === "added" ? "add" : "remove"
                both([
                    {kind, text: detail.name},
                    ...(detail.change === "added"
                        ? [detail.address, detail.description]
                              .filter((text): text is string => Boolean(text))
                              .map((text) => ({kind: "same" as const, text}))
                        : []),
                    ...(detail.change === "added"
                        ? (detail.files ?? []).map((file) => ({
                              kind: "same" as const,
                              text: file.executable ? `${file.path} · ${canRun}` : file.path,
                          }))
                        : []),
                ])
                break
            }
            case "user_step":
                both([{kind: "same", text: detail.step}])
                break
        }
    }
    return {full, short}
}

/**
 * The full change in the dialog every dock uses (a bottom sheet on a phone). Closing never denies,
 * and gives focus back to the trigger.
 */
const FullChange = ({
    trigger,
    title,
    summary,
    lines,
    risks,
}: {
    trigger: ReactElement
    title: string
    summary?: string
    lines: DiffLine[]
    risks: string[]
}) => {
    const t = useT(approvalDockCatalog)
    const phone = useDockPhone()
    const [open, onOpenChange] = useState(false)
    const done = <Button onClick={() => onOpenChange(false)}>{t("chat.approvalDock.done")}</Button>
    const body = (
        <>
            <DiffBox lines={lines} maxHeight={300} />
            {risks.map((risk) => (
                <DockBanner key={risk} tone="warning">
                    {risk}
                </DockBanner>
            ))}
        </>
    )
    if (phone) {
        return (
            <BottomSheet
                open={open}
                onOpenChange={onOpenChange}
                title={title}
                trigger={trigger}
                hideClose
                actions={done}
                data-testid="change-full"
            >
                <div className="flex flex-col gap-2 px-4">
                    {summary ? (
                        <p className="m-0 text-meta text-muted-foreground">{summary}</p>
                    ) : null}
                    {body}
                </div>
            </BottomSheet>
        )
    }
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            <DialogContent
                data-testid="change-full"
                className="sm:max-w-2xl"
                {...(summary ? {} : {"aria-describedby": undefined})}
            >
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    {summary ? <DialogDescription>{summary}</DialogDescription> : null}
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-2">{body}</div>
                <DialogFooter>{done}</DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

/**
 * One change: a 36px row with a caret, its label and a plain summary. It opens in place to the
 * change in a diff box (the first lines, then "Show the full change"). On a phone the row stacks
 * its lines and a tap opens the full change.
 */
const ChangeRow = ({block, defaultOpen}: {block: ChangeBlock; defaultOpen: boolean}) => {
    const t = useT(approvalDockCatalog)
    const tChange = useT(chatChangeCardStatesCatalog, chatChangeCardCatalog)
    const phone = useDockPhone()
    const [open, setOpen] = useState(defaultOpen)
    const label = rowLabel(block)
    const summary = blockSummary(block, tChange)
    const lines = blockLines(
        block,
        (count) => t("chat.approvalDock.unchangedLines", {count}),
        tChange("chat.changeCard.canRun"),
    )
    const risks = block.risks.map((risk) => risk.message)
    const opens = lines.full.length > 0
    const longer = lines.short.length > INLINE_LINES || lines.full.length > lines.short.length
    const fullChange = (trigger: ReactElement) => (
        <FullChange
            trigger={trigger}
            title={label}
            summary={summary}
            lines={lines.full}
            risks={risks}
        />
    )
    const riskNote = (shown: boolean) =>
        risks.length && !shown ? (
            <span className="flex flex-col" data-testid="change-risk">
                {risks.map((risk) => (
                    <span
                        key={risk}
                        className="flex items-center gap-1 text-meta text-warning [text-wrap:pretty]"
                    >
                        <WarningIcon aria-hidden size={12} className="shrink-0" />
                        {risk}
                    </span>
                ))}
            </span>
        ) : undefined

    if (phone) {
        return (
            <div data-testid="change-row" data-fails={block.fails || undefined}>
                {opens ? (
                    fullChange(
                        <DockRow
                            label={label}
                            sub={summary}
                            note={riskNote(false)}
                            state={block.fails ? "error" : "idle"}
                            className="rounded-sm"
                            onClick={() => undefined}
                        />,
                    )
                ) : (
                    <DockRow
                        label={label}
                        sub={summary}
                        note={riskNote(false)}
                        state={block.fails ? "error" : "idle"}
                        className="rounded-sm"
                    />
                )}
            </div>
        )
    }
    const shown = open && opens
    return (
        <div data-testid="change-row" data-fails={block.fails || undefined}>
            <DockRow
                end={opens ? <CollapseCaret open={shown} /> : undefined}
                label={label}
                summary={summary}
                note={riskNote(shown)}
                state={block.fails ? "error" : "idle"}
                className="rounded-sm"
                onClick={opens ? () => setOpen((value) => !value) : undefined}
                aria-expanded={opens ? shown : undefined}
            />
            {opens ? (
                <HeightCollapse open={shown} fade>
                    <div className="flex flex-col items-start gap-1 px-2 pb-1 pt-0.5">
                        <DiffBox
                            lines={lines.short.slice(0, INLINE_LINES)}
                            className="bg-transparent py-0"
                        />
                        {longer
                            ? fullChange(
                                  <Button
                                      variant="link"
                                      size="xs"
                                      className="border-x-0 px-0 font-normal text-muted-foreground no-underline underline-offset-2 hover:text-foreground hover:underline"
                                  >
                                      {t("chat.approvalDock.showFull", {count: lines.full.length})}
                                  </Button>,
                              )
                            : null}
                    </div>
                </HeightCollapse>
            ) : null}
        </div>
    )
}

/** The changes of one call: one row per change in one box, 4px apart. */
export const ChangeRows = ({blocks, startOpen}: {blocks: ChangeBlock[]; startOpen: boolean}) => {
    const phone = useDockPhone()
    return (
        <div className="flex flex-col gap-1 rounded-md bg-secondary p-1">
            {blocks.map((block, index) => (
                <ChangeRow
                    key={`${block.path.join("›")}-${index}`}
                    block={block}
                    defaultOpen={startOpen && !phone && blocks.length === 1}
                />
            ))}
        </div>
    )
}
