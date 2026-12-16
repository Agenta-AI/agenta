import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {cn} from "@agenta/ui/ui"
import {ArrowsOutLineVertical} from "@phosphor-icons/react"

import {foldDiff, type FileDiffLine} from "../../model"

const LINE_STYLE = {
    add: {fill: "bg-success/10", sign: "+", tone: "text-success"},
    remove: {fill: "bg-destructive/10", sign: "−", tone: "text-destructive"},
    same: {fill: "", sign: "", tone: ""},
} as const

const DiffLine = ({line}: {line: FileDiffLine}) => {
    if (line.kind === "gap") return <div aria-hidden className="my-1 h-px bg-border-muted" />
    const {fill, sign, tone} = LINE_STYLE[line.kind]
    return (
        <div className={cn("flex min-h-5 min-w-full w-fit", fill)}>
            <span
                aria-hidden
                className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground"
            >
                {line.number}
            </span>
            <span className={cn("w-4 shrink-0 select-none", tone)}>{sign}</span>
            <span className="whitespace-pre pr-3">{line.text}</span>
        </div>
    )
}

/** A file's changed lines. A long run of unchanged ones folds into one row. */
export const DiffView = ({lines, label}: {lines: readonly FileDiffLine[]; label: string}) => {
    const t = useT(chatTranscriptCatalog)
    const rows = useMemo(() => foldDiff(lines), [lines])
    const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set())
    return (
        <div
            role="region"
            aria-label={label}
            tabIndex={0}
            className="focus-ring-inset overflow-x-auto border-0 border-t border-solid border-border-muted py-1 font-mono text-code-sm leading-5 text-foreground"
        >
            {rows.map((row, at) => {
                if (row.kind !== "fold") return <DiffLine key={at} line={row} />
                if (opened.has(row.key))
                    return row.lines.map((line, n) => <DiffLine key={`${at}:${n}`} line={line} />)
                return (
                    <button
                        key={at}
                        type="button"
                        onClick={() => setOpened((held) => new Set([...held, row.key]))}
                        className="focus-ring-inset sticky left-0 flex h-7 w-full cursor-pointer items-center gap-2 border-0 bg-muted px-3 font-sans text-meta text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <ArrowsOutLineVertical aria-hidden size={14} />
                        {t("chat.transcript.moreLines", {count: row.lines.length})}
                    </button>
                )
            })}
        </div>
    )
}
